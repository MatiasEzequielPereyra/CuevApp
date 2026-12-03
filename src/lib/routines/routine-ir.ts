import {
  normalizeExerciseName,
  parseRoutinePrescription,
  parseRoutineStructure,
  resolveExerciseReference,
  type ExerciseResolution,
  type ParsedRoutine,
  type RoutineExerciseCandidate,
  type RoutinePrescription,
} from "./interpreter.ts";

export type RoutineIRExercise = {
  sourceName: string;
  normalizedName: string;
  resolution: ExerciseResolution;
};

export type RoutineIRProgression = {
  week: number;
  sourceText: string;
  prescription: RoutinePrescription;
};

export type RoutineIREntry = {
  /** Deterministic within this parse; not a persisted database identifier. */
  key: string;
  kind: "warmup" | "section";
  sectionLabel: string | null;
  sourceText: string;
  exercises: RoutineIRExercise[];
  /** Shared prescription for the complete entry, including explicit pairings. */
  prescription: RoutinePrescription;
  progressions: RoutineIRProgression[];
  needsCoachReview: boolean;
};

export type RoutineIRDay = {
  label: string;
  warmup: RoutineIREntry[];
  sections: Array<{ label: string; entries: RoutineIREntry[] }>;
  notes: string[];
};

export type RoutineIntermediateRepresentation = {
  source: string;
  preamble: string[];
  days: RoutineIRDay[];
  /** Text kept verbatim for review; it is never silently discarded. */
  unclassifiedText: string[];
  needsCoachReview: boolean;
};

function buildEntry(
  entry: ParsedRoutine["days"][number]["warmup"][number],
  dayIndex: number,
  kind: "warmup" | "section",
  sectionLabel: string | null,
  entryIndex: number,
  catalog: readonly RoutineExerciseCandidate[],
): RoutineIREntry {
  const prescription = parseRoutinePrescription(entry.raw);
  const exerciseNames = prescription.instructions
    .split(/\s+\+\s+/)
    .map(name => name.trim())
    .filter(Boolean);
  const exercises = exerciseNames.map(instruction => {
    // Prefer the longest exact catalog name/alias at the beginning of the
    // instruction. This allows coach cues after an exercise name without
    // fuzzy matching or discarding the original instruction text.
    const normalizedInstruction = normalizeExerciseName(instruction);
    const prefixes = catalog.flatMap(candidate => [
      candidate.name,
      ...(candidate.aliases ?? []),
    ]).map(label => ({
      label,
      normalized: normalizeExerciseName(label),
    })).filter(item => item.normalized && (
      normalizedInstruction === item.normalized
      || normalizedInstruction.startsWith(`${item.normalized} `)
    )).sort((a, b) => b.normalized.length - a.normalized.length);
    const selected = prefixes[0];
    const sourceWords = [...instruction.matchAll(/[\\p{L}\\p{N}]+/gu)];
    const matchedWordCount = selected?.normalized.split(" ").length ?? 0;
    const matchedEnd = matchedWordCount > 0
      ? (sourceWords[matchedWordCount - 1]?.index ?? -1) + (sourceWords[matchedWordCount - 1]?.[0].length ?? 0)
      : -1;
    const sourceName = matchedEnd > 0 ? instruction.slice(0, matchedEnd).trim() : instruction;
    return {
      sourceName,
      normalizedName: normalizeExerciseName(sourceName),
      resolution: resolveExerciseReference(selected?.label ?? sourceName, catalog),
    };
  });
  const progressions = entry.progressions.map(progression => ({
    week: progression.week,
    sourceText: progression.raw,
    prescription: parseRoutinePrescription(progression.prescription),
  }));

  return {
    key: `day-${dayIndex + 1}:${kind}:${sectionLabel ?? "none"}:${entryIndex + 1}`,
    kind,
    sectionLabel,
    sourceText: entry.raw,
    exercises,
    prescription,
    progressions,
    needsCoachReview: exercises.some(exercise => exercise.resolution.status !== "matched"),
  };
}

/**
 * Builds the shared, format-neutral representation used by future free-text
 * and block adapters. It does not create exercises, guess catalog matches,
 * rewrite source text, or save anything.
 */
export function parseRoutineIntermediateRepresentation(
  source: string,
  catalog: readonly RoutineExerciseCandidate[],
): RoutineIntermediateRepresentation {
  const parsed = parseRoutineStructure(source);
  const days = parsed.days.map((day, dayIndex) => {
    const warmup = day.warmup.map((entry, entryIndex) =>
      buildEntry(entry, dayIndex, "warmup", null, entryIndex, catalog));
    const sections = day.sections.map(section => ({
      label: section.label,
      entries: section.entries.map((entry, entryIndex) =>
        buildEntry(entry, dayIndex, "section", section.label, entryIndex, catalog)),
    }));
    return { label: day.label, warmup, sections, notes: [...day.notes] };
  });
  const unclassifiedText = [...parsed.preamble, ...days.flatMap(day => day.notes)];
  const hasUnresolvedExercise = days.some(day =>
    [...day.warmup, ...day.sections.flatMap(section => section.entries)]
      .some(entry => entry.needsCoachReview));
  return {
    source: parsed.source,
    preamble: [...parsed.preamble],
    days,
    unclassifiedText,
    needsCoachReview: hasUnresolvedExercise || unclassifiedText.length > 0,
  };
}
