"use client";

import { useEffect, useRef, useState } from "react";
import {
  toBlockRoutineOutput,
  toFreeTextRoutineOutput,
  type RoutineAdapterIssue,
} from "@/lib/routines/routine-adapters";
import { parseRoutineIntermediateRepresentation, type RoutineIRExercise } from "@/lib/routines/routine-ir";
import { normalizeExerciseName, type ExerciseResolution } from "@/lib/routines/interpreter";
import type { RoutineMention } from "@/lib/routines/mentions";
import { findRoutineTextMatches, buildRoutineTextMentions, type RoutineTextMatch } from "@/lib/routines/routine-text-matches";
import type { Exercise, PlanV2 } from "@/lib/routines/types";


type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type Format = "text" | "blocks";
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
      `/api/ejercicios?${new URLSearchParams({ offset: String(offset), active: "1" })}`,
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
  activeIds: ReadonlySet<string>,
  existing: readonly RoutineMention[],
) {
  const matches: RoutineTextMatch[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  const resolutions = new Map<RoutineIRExercise, ExerciseResolution>();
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
      let resolution: ExerciseResolution = exercise.resolution;
      if (resolution.status === "matched" && !activeIds.has(resolution.exerciseId)) {
        resolution = { status: "missing", exerciseId: null, matchedBy: null, candidateIds: [] };
      }
      resolutions.set(exercise, resolution);
      // Prescription parsing collapses whitespace. Locate the equivalent span
      // in the original entry so mention text and Unicode offsets stay literal.
      const pattern = exercise.sourceName.split(/\s+/)
        .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
      const match = new RegExp(pattern, "u").exec(source.slice(cursor, entryEnd));
      if (!match) continue;
      const matchStart = cursor + match.index;
      const matchEnd = matchStart + match[0].length;
      const start = Array.from(source.slice(0, matchStart)).length;
      const end = Array.from(source.slice(0, matchEnd)).length;
      const preserved = existing.find(mention => mention.start === start && mention.end === end && mention.text === match[0]);
      if (preserved) {
        resolution = { status: "matched", exerciseId: preserved.exercise_id, matchedBy: "name", candidateIds: [preserved.exercise_id] };
        resolutions.set(exercise, resolution);
      }
      matches.push({
        sourceName: match[0],
        start,
        end,
        resolution,
      });
      cursor = matchEnd;
    }
    searchFrom = entryEnd;
  }
  return { matches, ranges, resolutions };
}

function unresolvedIssues(
  ir: ReturnType<typeof parseRoutineIntermediateRepresentation>,
  resolutions: ReadonlyMap<RoutineIRExercise, ExerciseResolution> = new Map(),
): RoutineAdapterIssue[] {
  return collectEntries(ir).flatMap(entry => entry.exercises.flatMap(exercise => {
    const resolution = resolutions.get(exercise) ?? exercise.resolution;
    if (resolution.status === "matched") return [];
    const ambiguous = resolution.status === "ambiguous";
    return [{
      code: ambiguous ? "ambiguous-exercise" as const : "missing-exercise" as const,
      message: ambiguous
        ? `“${exercise.sourceName}” coincide con más de un ejercicio del catálogo.`
        : `“${exercise.sourceName}” no existe en el catálogo.`,
      sourceText: entry.sourceText,
      ...(!ambiguous ? { exerciseName: exercise.sourceName } : {}),
      ...(ambiguous ? { candidateIds: resolution.candidateIds } : {}),
    }];
  }));
}

export function RoutineInterpreterPanel({
  format,
  source,
  mentions = [],
  disabled,
  onSourceChange,
  onApplyText,
  onApplyBlocks,
}: Props) {
  const [loadingRequest, setLoadingRequest] = useState<{ source: string; sequence: number } | null>(null);
  const [error, setError] = useState("");
  const [reviewState, setReview] = useState<Review | null>(null);
  const [appliedKey, setAppliedKey] = useState<string | null>(null);

  const request = useRef(0);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const dictationActive = useRef(false);
  const dictationBase = useRef("");
  const [dictating, setDictating] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [exerciseToCreate, setExerciseToCreate] = useState<string | null>(null);
  const [newExerciseName, setNewExerciseName] = useState("");
  const [newExerciseTrackingMode, setNewExerciseTrackingMode] = useState<"weight" | "time">("weight");
  const [creatingExercise, setCreatingExercise] = useState(false);
  const [createExerciseError, setCreateExerciseError] = useState("");

  useEffect(() => () => {
    dictationActive.current = false;
    recognition.current?.stop();
    recognition.current = null;
  }, []);

  function startDictation() {
    if (disabled || loading || dictating || !onSourceChange) return;
    const speechWindow = window as Window & {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRecognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceError("Este navegador no permite dictado por voz. Probá con Chrome o Edge actualizado.");
      return;
    }
    setVoiceError("");
    setError("");
    setReview(null);
    setAppliedKey(null);
    dictationBase.current = source.trim() ? source.trimEnd() + "\n" : "";
    const instance = new SpeechRecognition();
    instance.lang = "es-AR";
    instance.continuous = true;
    instance.interimResults = true;
    instance.onresult = event => {
      const transcript = Array.from(event.results).map(result => result[0].transcript).join("").trim();
      if (transcript) onSourceChange(dictationBase.current + transcript);
    };
    instance.onerror = event => {
      if (event.error === "no-speech") return;
      dictationActive.current = false;
      setVoiceError(event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "No se concedió permiso para usar el micrófono. Habilitalo en el navegador."
        : "No pudimos completar el dictado. Podés volver a intentarlo.");
      setDictating(false);
      recognition.current = null;
    };
    instance.onend = () => {
      if (dictationActive.current) {
        // Some browsers end a continuous session after a pause. Restart the
        // same recognizer while the user still has dictation enabled.
        try {
          instance.start();
          return;
        } catch {
          dictationActive.current = false;
          setVoiceError("El dictado se interrumpió. Podés volver a iniciarlo; el texto transcripto se conserva.");
        }
      }
      setDictating(false);
      recognition.current = null;
    };
    recognition.current = instance;
    dictationActive.current = true;
    try {
      instance.start();
      setDictating(true);
    } catch {
      dictationActive.current = false;
      recognition.current = null;
      setDictating(false);
      setVoiceError("No pudimos iniciar el micrófono. Comprobá los permisos del navegador.");
    }
  }

  function stopDictation() {
    dictationActive.current = false;
    recognition.current?.stop();
    setDictating(false);
  }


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
      // Historical labels help locate existing mentions, but only their exact
      // spans may reuse inactive identities. New references use the active set.
      const candidates = catalog.map(item => ({ id: item.id, name: item.name }));
      if (format === "text") {
        const activeNames = catalog.map(item => normalizeExerciseName(item.name)).filter(Boolean);
        const historical = mentions.filter(mention => {
          const name = normalizeExerciseName(mention.text);
          return !activeNames.some(active => name === active || name.startsWith(`${active} `));
        });
        candidates.push(...historical.map(mention => ({ id: mention.exercise_id, name: mention.text })));
      }
      const ir = parseRoutineIntermediateRepresentation(source, candidates);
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
        const structuredMatches = buildStructuredTextMatches(output.text, ir, new Set(catalog.map(item => item.id)), mentions);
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
        const issues = [...unresolvedIssues(ir, structuredMatches.resolutions), ...textIssues].filter((issue, index, all) =>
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
      setLoadingRequest(current => current?.sequence === sequence ? null : current);
    }
  }

  const incomplete = review?.issues.some(issue => issue.code === "incomplete-prescription") ?? false;
  const unresolvedText = review?.issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise") ?? false;
  const unresolvedBlocks = review?.issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise" || issue.code === "empty-entry") ?? false;

  async function createMissingExercise() {
    const name = newExerciseName.trim().slice(0, 120);
    if (!name || disabled || creatingExercise) return;
    setCreatingExercise(true);
    setCreateExerciseError("");
    try {
      const response = await fetch("/api/ejercicios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          id: crypto.randomUUID(), name, active: true, revision: 0,
          description: "", video_url: null, video_path: null,
          tracking_mode: newExerciseTrackingMode,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.exercise) {
        throw new Error(response.status === 409
          ? data.message || "Ya existe un ejercicio similar. Volvé a interpretar para buscarlo."
          : data.message || "No se pudo crear el ejercicio.");
      }
      setExerciseToCreate(null);
      setNewExerciseName("");
      setReview(null);
      await interpret();
    } catch (cause) {
      setCreateExerciseError(cause instanceof Error ? cause.message : "No se pudo crear el ejercicio.");
    } finally {
      setCreatingExercise(false);
    }
  }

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
    {format === "blocks" && <div className="routine-interpreter-source">
      <label htmlFor="routine-interpreter-block-source">Texto de la rutina para interpretar</label>
      <textarea
        id="routine-interpreter-block-source"
        rows={12}
        maxLength={40000}
        value={source}
        disabled={disabled || loading || dictating}
        onInput={event => {
          const nextSource = event.currentTarget.value;
          onSourceChange?.(nextSource);
          setLoadingRequest(null);
          setReview(null);
          setAppliedKey(null);
        }}
        placeholder={"Escribí o pegá la rutina por bloques…\n\nDía 1\nA. Sentadilla 3x8\nB. Plancha 3x30seg"}
      />
    </div>}
    {format === "blocks" && <div className="routine-voice-input">
      <div className="routine-actions">
        <button type="button" disabled={disabled || loading || dictating} onClick={startDictation}>🎙️ Dictar rutina</button>
        {dictating && <button type="button" onClick={stopDictation}>Detener dictado</button>}
        {dictating && <span role="status">Escuchando… Hablá con claridad; podés detenerte cuando termines.</span>}
      </div>
      {voiceError && <p role="alert">{voiceError}</p>}
      <p>El dictado se transcribe en el editor. Revisá y corregí el texto antes de interpretarlo.</p>
    </div>}
    <div className="routine-actions">
      <button type="button" className="routine-primary" disabled={disabled || loading || dictating || !source.trim()} onClick={() => void interpret()}>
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
          {format === "blocks" && issue.code === "missing-exercise" && issue.exerciseName && <>
            {exerciseToCreate === issue.exerciseName ? <div className="routine-interpreter-create-exercise">
              <label>Nombre del ejercicio
                <input value={newExerciseName} maxLength={120} disabled={creatingExercise}
                  onChange={event => setNewExerciseName(event.target.value)} />
              </label>
              <label>Registro
                <select value={newExerciseTrackingMode} disabled={creatingExercise}
                  onChange={event => setNewExerciseTrackingMode(event.target.value as "weight" | "time")}>
                  <option value="weight">Peso (kg)</option>
                  <option value="time">Tiempo (sin kg)</option>
                </select>
              </label>
              {createExerciseError && <span role="alert">{createExerciseError}</span>}
              <div className="routine-actions">
                <button type="button" disabled={creatingExercise || !newExerciseName.trim()}
                  onClick={() => void createMissingExercise()}>{creatingExercise ? "Creando…" : "Crear ejercicio y reinterpretar"}</button>
                <button type="button" disabled={creatingExercise} onClick={() => { setExerciseToCreate(null); setCreateExerciseError(""); }}>Cancelar</button>
              </div>
            </div> : <button type="button" disabled={disabled || creatingExercise} onClick={() => {
              setExerciseToCreate(issue.exerciseName!);
              setNewExerciseName(issue.exerciseName!);
              setCreateExerciseError("");
            }}>Crear en el catálogo</button>}
          </>}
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
        No se puede aplicar una rutina por bloques mientras haya ejercicios sin resolver. Corregí el nombre en el texto o incorporá el ejercicio al catálogo antes de volver a interpretar.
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
