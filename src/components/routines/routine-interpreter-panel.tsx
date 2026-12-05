"use client";

import { useEffect, useRef, useState } from "react";
import {
  toBlockRoutineOutput,
  toFreeTextRoutineOutput,
  type RoutineAdapterIssue,
} from "@/lib/routines/routine-adapters";
import { parseRoutineIntermediateRepresentation } from "@/lib/routines/routine-ir";
import { normalizeExerciseName, resolveExerciseReference, type RoutineExerciseCandidate } from "@/lib/routines/interpreter";
import type { RoutineMention } from "@/lib/routines/mentions";
import type { Exercise, PlanV2 } from "@/lib/routines/types";
import { TextRoutineEditor } from "@/components/routines/text-routine-editor";

type Format = "text" | "blocks";
const EMPTY_MENTIONS: RoutineMention[] = [];
type Props = {
  format: Format;
  source: string;
  mentions?: RoutineMention[];
  disabled: boolean;
  onSourceChange?: (value: string) => void;
  onApplyText: (value: string, mentions: RoutineMention[]) => void;
  onApplyBlocks: (plan: PlanV2, preservedNotes: string[]) => void;
};

type Review = {
  issues: RoutineAdapterIssue[];
  preservedText: string[];
  matched: number;
  unresolved: number;
  entryCount: number;
  recognized: Array<{ sourceName: string; catalogName: string }>;
  plan: PlanV2 | null;
  text: string | null;
  mentions: RoutineMention[];
  needsCoachReview: boolean;
};

async function loadExerciseCatalog(): Promise<Exercise[]> {
  const exercises: Exercise[] = [];
  let offset = 0;
  for (let page = 0; page < 100; page++) {
    const response = await fetch(
      `/api/ejercicios?${new URLSearchParams({ offset: String(offset) })}`,
      { cache: "no-store", signal: AbortSignal.timeout(15000) },
    );
    const result = await response.json();
    if (!response.ok || !Array.isArray(result.exercises)) {
      throw new Error(result.message || "No pudimos cargar el catálogo de ejercicios.");
    }
    exercises.push(...result.exercises);
    if (result.next === null || result.next === undefined) return exercises;
    if (!Number.isSafeInteger(result.next) || result.next <= offset) {
      throw new Error("El catálogo devolvió una paginación inválida.");
    }
    offset = result.next;
  }
  throw new Error("El catálogo es demasiado grande para interpretarlo en una sola operación.");
}

function collectEntries(ir: ReturnType<typeof parseRoutineIntermediateRepresentation>) {
  return ir.days.flatMap(day => [
    ...day.warmup,
    ...day.sections.flatMap(section => section.entries),
  ]);
}

function buildStructuredTextMatches(
  source: string,
  ir: ReturnType<typeof parseRoutineIntermediateRepresentation>,
): { matches: TextMatch[]; ranges: Array<{ start: number; end: number }> } {
  const matches: TextMatch[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;
  for (const entry of collectEntries(ir)) {
    const entryStart = source.indexOf(entry.sourceText, searchFrom);
    if (entryStart < 0) continue;
    const entryEnd = entryStart + entry.sourceText.length;
    const start = Array.from(source.slice(0, entryStart)).length;
    const end = Array.from(source.slice(0, entryEnd)).length;
    ranges.push({ start, end });
    let cursor = entryStart;
    for (const exercise of entry.exercises) {
      const matchStart = source.indexOf(exercise.sourceName, cursor);
      if (matchStart < 0 || matchStart + exercise.sourceName.length > entryEnd) continue;
      const matchEnd = matchStart + exercise.sourceName.length;
      matches.push({
        sourceName: exercise.sourceName,
        start: Array.from(source.slice(0, matchStart)).length,
        end: Array.from(source.slice(0, matchEnd)).length,
        resolution: exercise.resolution,
      });
      cursor = matchEnd;
    }
    searchFrom = entryEnd;
  }
  return { matches, ranges };
}

type TextMatch = {
  sourceName: string;
  start: number;
  end: number;
  resolution: ReturnType<typeof resolveExerciseReference>;
};

function findTextMatches(source: string, catalog: readonly RoutineExerciseCandidate[], excludedRanges: Array<{ start: number; end: number }> = []): TextMatch[] {
  const sourceCharacters = Array.from(source);
  const normalizedCharacters: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  sourceCharacters.forEach((character, index) => {
    const folded = character.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");
    for (const unit of Array.from(folded)) {
      if (/[\p{L}\p{N}]/u.test(unit)) {
        normalizedCharacters.push(unit);
        starts.push(index);
        ends.push(index + 1);
      } else if (normalizedCharacters.length && normalizedCharacters.at(-1) !== " ") {
        normalizedCharacters.push(" ");
        starts.push(index);
        ends.push(index + 1);
      }
    }
  });
  while (normalizedCharacters.at(-1) === " ") {
    normalizedCharacters.pop();
    starts.pop();
    ends.pop();
  }
  const normalizedSource = normalizedCharacters.join("");
  const matches: TextMatch[] = [];

  for (const exercise of catalog) {
    const normalizedName = normalizeExerciseName(exercise.name);
    if (!normalizedName) continue;
    let cursor = 0;
    while (cursor <= normalizedSource.length - normalizedName.length) {
      const index = normalizedSource.indexOf(normalizedName, cursor);
      if (index < 0) break;
      const endIndex = index + normalizedName.length;
      const before = normalizedSource[index - 1];
      const after = normalizedSource[endIndex];
      if ((!before || before === " ") && (!after || after === " ")) {
        const start = starts[index];
        const end = ends[endIndex - 1];
        if (start !== undefined && end !== undefined) {
          const excluded = excludedRanges.some(range => start < range.end && end > range.start);
          if (!excluded) {
            const sourceName = sourceCharacters.slice(start, end).join("");
            matches.push({ sourceName, start, end, resolution: resolveExerciseReference(sourceName, catalog) });
          }
        }
      }
      cursor = index + 1;
    }
  }

  matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const selected: TextMatch[] = [];
  for (const match of matches) {
    if (selected.some(item => match.start < item.end && match.end > item.start)) continue;
    if (selected.some(item => item.start === match.start && item.end === match.end)) continue;
    selected.push(match);
  }
  return selected;
}

function buildTextMentions(matches: TextMatch[], existing: RoutineMention[]): RoutineMention[] {
  const result = [...existing];
  for (const match of matches) {
    if (match.resolution.status !== "matched") continue;
    if (result.some(item => match.start < item.end && match.end > item.start)) continue;
    result.push({ exercise_id: match.resolution.exerciseId, start: match.start, end: match.end, text: match.sourceName });
  }
  return result.sort((a, b) => a.start - b.start);
}
function unresolvedIssues(ir: ReturnType<typeof parseRoutineIntermediateRepresentation>): RoutineAdapterIssue[] {
  return collectEntries(ir).flatMap(entry => entry.exercises.flatMap(exercise => {
    if (exercise.resolution.status === "matched") return [];
    const ambiguous = exercise.resolution.status === "ambiguous";
    return [{
      code: ambiguous ? "ambiguous-exercise" as const : "missing-exercise" as const,
      message: ambiguous
        ? `“${exercise.sourceName}” coincide con más de un ejercicio del catálogo.`
        : `“${exercise.sourceName}” no existe en el catálogo.`,
      sourceText: entry.sourceText,
      ...(ambiguous ? { candidateIds: exercise.resolution.candidateIds } : {}),
    }];
  }));
}

export function RoutineInterpreterPanel({
  format,
  source,
  mentions = EMPTY_MENTIONS,
  disabled,
  onSourceChange,
  onApplyText,
  onApplyBlocks,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [applied, setApplied] = useState(false);
  const [sourceMentions, setSourceMentions] = useState<RoutineMention[]>([]);
  const request = useRef(0);

  useEffect(() => {
    request.current += 1;
    setReview(null);
    setApplied(false);
    setLoading(false);
    setError("");
  }, [source, format]);

  async function interpret() {
    if (disabled || loading || !source.trim()) return;
    const sequence = ++request.current;
    setLoading(true);
    setError("");
    setReview(null);
    setApplied(false);
    try {
      const catalog = await loadExerciseCatalog();
      if (sequence !== request.current) return;
      const ir = parseRoutineIntermediateRepresentation(source, catalog.map(item => ({
        id: item.id,
        name: item.name,
      })));
      const entries = collectEntries(ir);
      const matched = entries.reduce((total, entry) => total
        + entry.exercises.filter(item => item.resolution.status === "matched").length, 0);
      const unresolved = unresolvedIssues(ir);
      const recognized = entries.flatMap(entry => entry.exercises.flatMap(exercise => {
        const resolution = exercise.resolution;
        if (resolution.status !== "matched") return [];
        const catalogExercise = catalog.find(item => item.id === resolution.exerciseId);
        return [{ sourceName: exercise.sourceName, catalogName: catalogExercise?.name ?? exercise.sourceName }];
      }));
      if (format === "text") {
        const output = toFreeTextRoutineOutput(ir);
        const structuredMatches = buildStructuredTextMatches(output.text, ir);
        const unstructuredMatches = findTextMatches(output.text, catalog, structuredMatches.ranges);
        const textMatches = [...structuredMatches.matches, ...unstructuredMatches].sort((a, b) => a.start - b.start);
        const textIssues: RoutineAdapterIssue[] = unstructuredMatches.flatMap(match => {
          if (match.resolution.status !== "ambiguous") return [];
          return [{
            code: "ambiguous-exercise" as const,
            message: `“${match.sourceName}” coincide con más de un ejercicio del catálogo.`,
            sourceText: match.sourceName,
            candidateIds: match.resolution.candidateIds,
          }];
        });
        const matchedText = textMatches.flatMap(match => {
          const resolution = match.resolution;
          if (resolution.status !== "matched") return [];
          const exercise = catalog.find(item => item.id === resolution.exerciseId);
          return [{ sourceName: match.sourceName, catalogName: exercise?.name ?? match.sourceName }];
        });
        const issues = [...unresolved, ...textIssues].filter((issue, index, all) =>
          all.findIndex(item => item.code === issue.code && item.sourceText === issue.sourceText) === index);
        setReview({
          issues,
          preservedText: [],
          matched: matchedText.length,
          unresolved: issues.filter(issue => issue.code === "missing-exercise" || issue.code === "ambiguous-exercise").length,
          entryCount: entries.length,
          recognized: matchedText,
          plan: null,
          text: output.text,
          mentions: buildTextMentions(textMatches, mentions),
          needsCoachReview: issues.length > 0,
        });
      } else {
        const output = toBlockRoutineOutput(ir, () => crypto.randomUUID());
        setReview({
          issues: output.issues,
          preservedText: output.preservedText,
          matched,
          unresolved: unresolved.length,
          entryCount: entries.length,
          recognized,
          plan: output.plan,
          text: null,
          mentions: [],
          needsCoachReview: output.needsCoachReview,
        });
      }
    } catch (cause) {
      if (sequence === request.current) setError(cause instanceof Error ? cause.message : "No pudimos interpretar el texto.");
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }

  const incomplete = review?.issues.some(issue => issue.code === "incomplete-prescription") ?? false;
  const unresolvedBlocks = review?.issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise" || issue.code === "empty-entry") ?? false;

  function apply() {
    if (!review || applied || disabled) return;
    if (format === "text" && review.text !== null) {
      onApplyText(review.text, review.mentions);
      setApplied(true);
      return;
    }
    if (format === "blocks" && review.plan && !unresolvedBlocks && !incomplete) {
      const irNotes = review.issues
        .filter(issue => issue.code === "unclassified-text")
        .map(issue => issue.sourceText);
      onApplyBlocks(review.plan, [...new Set(irNotes)]);
      setApplied(true);
    }
  }

  return <section className="routine-interpreter-panel" aria-label="Interpretar rutina">
    {format === "blocks" && <TextRoutineEditor
      label="Texto de la rutina para interpretar"
      value={source}
      mentions={sourceMentions}
      disabled={disabled || loading}
      onChange={(value, nextMentions) => {
        onSourceChange?.(value);
        setSourceMentions(nextMentions);
        setReview(null);
        setApplied(false);
      }}
    />}
    <div className="routine-actions">
      <button type="button" className="routine-primary" disabled={disabled || loading || !source.trim()} onClick={() => void interpret()}>
        {loading ? "Interpretando…" : "Interpretar"}
      </button>
      {review && <span role="status">{review.matched} ejercicios reconocidos · {review.unresolved} sin resolver</span>}
    </div>
    {error && <p role="alert">{error}</p>}
    {review && <div className="routine-interpreter-review" aria-live="polite">
      <h3>Revisión de la interpretación</h3>
      {review.needsCoachReview
        ? <p role="status">La rutina contiene elementos que requieren revisión. No se aplicará nada hasta que confirmes.</p>
        : <p role="status">No se detectaron incidencias. Revisá igualmente el resultado antes de aplicarlo.</p>}
      {!!review.issues.length && <ul>
        {review.issues.map((issue, index) => <li key={`${issue.code}-${index}`}>
          <strong>{issue.message}</strong>
          <span>{issue.sourceText}</span>
        </li>)}
      </ul>}
      {!!review.recognized.length && <details>
        <summary>Ejercicios reconocidos ({review.recognized.length})</summary>
        <ul>
          {review.recognized.map((item, index) => <li key={item.sourceName + '-' + index}>
            {item.sourceName === item.catalogName ? item.catalogName : item.sourceName + ' → ' + item.catalogName}
          </li>)}
        </ul>
      </details>}
      {!!review.preservedText.length && <details>
        <summary>Texto e indicaciones conservadas ({review.preservedText.length})</summary>
        {review.preservedText.map((item, index) => <p key={index}>{item}</p>)}
      </details>}
      {format === "blocks" && review.plan && <details className="routine-interpreter-plan-preview" open>
        <summary>Vista previa de días y bloques ({review.plan.days.length} días)</summary>
        {review.plan.days.map(day => <section key={day.id}>
          <h4>{day.name}</h4>
          {day.blocks.map(block => <div key={block.id}>
            <strong>{block.name} · {block.rounds} {block.rounds === 1 ? "vuelta" : "vueltas"}</strong>
            <ul>
              {block.exercises.map(exercise => <li key={exercise.id}>
                {exercise.name} — {exercise.mode === "time"
                  ? `${exercise.duration} ${exercise.unit === "seconds" ? "seg" : "min"}`
                  : `${exercise.reps} repeticiones${exercise.weight_kg === null ? "" : ` · ${exercise.weight_kg} kg`}`}
                {exercise.note && <span>{exercise.note}</span>}
              </li>)}
            </ul>
          </div>)}
        </section>)}
      </details>}
      {format === "blocks" && review.entryCount === 0 && <p role="alert">No encontramos ejercicios estructurados para convertir. Revisá el texto y usá el formato de texto libre si querés conservar indicaciones sin bloques.</p>}
      {format === "blocks" && (unresolvedBlocks || !review.plan) && <p role="alert">
        No se puede aplicar una rutina por bloques mientras haya ejercicios sin resolver. Corregí el nombre o usá «@» para buscar o crear el ejercicio y volvé a interpretar.
      </p>}
      {format === "blocks" && incomplete && <p role="alert">
        Hay prescripciones incompletas. Completá las series y las repeticiones o duración antes de aplicar; no se utilizarán valores predeterminados.
      </p>}
      <div className="routine-actions">
        <button type="button" className="routine-primary" disabled={disabled || applied
          || (format === "blocks" && (!review.plan || review.entryCount === 0 || unresolvedBlocks || incomplete))}
          onClick={apply}>
          {applied ? "Interpretación aplicada" : "Confirmar y aplicar"}
        </button>
        <button type="button" disabled={loading} onClick={() => { setReview(null); setApplied(false); }}>Descartar revisión</button>
      </div>
      {format === "text" && review.unresolved > 0 && <p>
        El texto original se conserva. Para vincular los ejercicios pendientes, usá la mención «@» en el editor; desde allí podés elegir uno del catálogo o crear uno nuevo.
      </p>}
    </div>}
  </section>;
}
