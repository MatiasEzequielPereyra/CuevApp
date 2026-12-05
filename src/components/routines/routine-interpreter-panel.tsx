"use client";

import { useEffect, useRef, useState } from "react";
import {
  toBlockRoutineOutput,
  toFreeTextRoutineOutput,
  type RoutineAdapterIssue,
} from "@/lib/routines/routine-adapters";
import { parseRoutineIntermediateRepresentation } from "@/lib/routines/routine-ir";
import { findRoutineTextMatches, buildRoutineTextMentions, type RoutineTextMatch } from "@/lib/routines/routine-text-matches";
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
  source: string;
  format: Format;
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
): { matches: RoutineTextMatch[]; ranges: Array<{ start: number; end: number }> } {
  const matches: RoutineTextMatch[] = [];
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
  const [loadingRequest, setLoadingRequest] = useState<{ source: string; sequence: number } | null>(null);
  const [error, setError] = useState("");
  const [reviewState, setReview] = useState<Review | null>(null);
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  const [sourceMentions, setSourceMentions] = useState<RoutineMention[]>([]);
  const request = useRef(0);

  useEffect(() => {
    request.current += 1;
  }, [source, format]);

  const loading = loadingRequest?.source === source;
  const review = reviewState && reviewState.source === source && reviewState.format === format ? reviewState : null;
  const applied = appliedKey === `${format}\\0${source}`;

  async function interpret() {
    if (disabled || loading || !source.trim()) return;
    const sequence = ++request.current;
    setLoadingRequest({ source, sequence });
    setError("");
    setReview(null);
    setAppliedKey(null);
    try {
      const catalog = await loadExerciseCatalog();
      if (sequence !== request.current) return;
      // A selection made through the @ autocomplete is an explicit coach
      // resolution. Feed that exact UUID-backed label to the parser as an alias;
      // never infer or create a catalog match from free-form text.
      const mentionedCatalog = catalog.map(item => {
        const selectedLabels = sourceMentions
          .filter(mention => mention.exercise_id === item.id
            && Array.from(source).slice(mention.start, mention.end).join("") === mention.text)
          .map(mention => mention.text);
        return {
          id: item.id,
          name: item.name,
          aliases: [...new Set(selectedLabels)],
        };
      });
      const ir = parseRoutineIntermediateRepresentation(source, mentionedCatalog);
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
        const unstructuredMatches = findRoutineTextMatches(output.text, catalog, structuredMatches.ranges);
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
          source, format,
          issues,
          preservedText: [],
          matched: matchedText.length,
          unresolved: issues.filter(issue => issue.code === "missing-exercise" || issue.code === "ambiguous-exercise").length,
          entryCount: entries.length,
          recognized: matchedText,
          plan: null,
          text: output.text,
          mentions: buildRoutineTextMentions(textMatches, mentions),
          needsCoachReview: issues.length > 0,
        });
      } else {
        const output = toBlockRoutineOutput(ir, () => crypto.randomUUID());
        setReview({
          source, format,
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
      if (sequence === request.current) setLoadingRequest(null);
    }
  }

  const incomplete = review?.issues.some(issue => issue.code === "incomplete-prescription") ?? false;
  const unresolvedText = review?.issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise") ?? false;
  const unresolvedBlocks = review?.issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise" || issue.code === "empty-entry") ?? false;

  function apply() {
    if (!review || applied || disabled) return;
    if (format === "text" && review.text !== null) {
      onApplyText(review.text, review.mentions);
      setAppliedKey(`${format}\\0${source}`);
      return;
    }
    if (format === "blocks" && review.plan && !unresolvedBlocks && !incomplete) {
      // Exercise-specific details already live in each PlanV2 exercise.note.
      // Only unclassified fragments belong in the routine's general observations.
      const preservedObservations = review.issues
        .filter(issue => issue.code === "unclassified-text")
        .map(issue => issue.sourceText);
      onApplyBlocks(review.plan, preservedObservations);
      setAppliedKey(`${format}\\0${source}`);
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
        setLoadingRequest(null);
        setSourceMentions(nextMentions);
        setReview(null);
        setAppliedKey(null);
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
          || (format === "text" && unresolvedText)
          || (format === "blocks" && (!review.plan || review.entryCount === 0 || unresolvedBlocks || incomplete))}
          onClick={apply}>
          {applied ? "Interpretación aplicada" : "Confirmar y aplicar"}
        </button>
        <button type="button" disabled={loading} onClick={() => { setReview(null); setAppliedKey(null); }}>Descartar revisión</button>
      </div>
      {format === "text" && <p>
        El texto original se conserva. Para vincular un ejercicio o crear uno que no exista en el catálogo, usá la mención «@» en el editor.
      </p>}
    </div>}
  </section>;
}
