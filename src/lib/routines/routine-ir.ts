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
  prescription: RoutinePrescription;
};
export type RoutineIRProgression = { week: number; sourceText: string; prescription: RoutinePrescription };
export type RoutineIREntry = {
  key: string;
  kind: "warmup" | "section";
  sectionLabel: string | null;
  sourceText: string;
  exercises: RoutineIRExercise[];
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
  unclassifiedText: string[];
  needsCoachReview: boolean;
};

type CatalogSpan = { start: number; end: number; label: string };

function catalogSpans(raw: string, catalog: readonly RoutineExerciseCandidate[]): CatalogSpan[] {
  const tokens = [...raw.matchAll(/[\p{L}\p{N}]+/gu)];
  const labels = catalog.flatMap(candidate => [candidate.name, ...(candidate.aliases ?? [])])
    .map(label => ({ label, words: normalizeExerciseName(label).split(" ").filter(Boolean) }))
    .filter(item => item.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length);
  const spans: CatalogSpan[] = [];
  let cursor = 0;
  while (cursor < tokens.length) {
    const found = labels.find(item => item.words.every((word, offset) =>
      normalizeExerciseName(tokens[cursor + offset]?.[0] ?? "") === word));
    if (!found) { cursor += 1; continue; }
    const first = tokens[cursor]!;
    const last = tokens[cursor + found.words.length - 1]!;
    spans.push({ start: first.index, end: last.index + last[0].length, label: found.label });
    cursor += found.words.length;
  }
  return spans;
}

function exercisePrefix(instruction: string, catalog: readonly RoutineExerciseCandidate[]) {
  const normalized = normalizeExerciseName(instruction);
  const labels = catalog.flatMap(candidate => [candidate.name, ...(candidate.aliases ?? [])])
    .map(label => ({ label, normalized: normalizeExerciseName(label) }))
    .filter(item => item.normalized && (
      normalized === item.normalized || normalized.startsWith(`${item.normalized} `)
    ))
    .sort((a, b) => b.normalized.length - a.normalized.length);
  const selected = labels[0];
  if (!selected) return { sourceName: instruction.trim(), resolution: resolveExerciseReference(instruction, catalog) };
  const sourceWords = [...instruction.matchAll(/[\p{L}\p{N}]+/gu)];
  const count = selected.normalized.split(" ").length;
  const last = sourceWords[count - 1];
  const end = last ? last.index + last[0].length : instruction.length;
  return {
    sourceName: instruction.slice(0, end).trim(),
    resolution: resolveExerciseReference(selected.label, catalog),
  };
}

function splitExerciseParts(raw: string, catalog: readonly RoutineExerciseCandidate[]) {
  const spans = catalogSpans(raw, catalog);
  if (spans.length >= 2) {
    return spans.map((span, index) => {
      const end = spans[index + 1]?.start ?? raw.length;
      return raw.slice(span.start, end).replace(/\s*(?:\by\b|\+)\s*$/i, "").trim();
    }).filter(Boolean);
  }
  const spokenPair = raw.match(/^(.+?\d+\s*[x×]\s*\d+(?:[.,]\d+)?(?:\s*(?:seg(?:undos?)?|s|min(?:utos?)?))?[^\n]*?)\s+\by\b\s+(.+)/i);
  if (spokenPair) return [spokenPair[1]!.trim(), spokenPair[2]!.trim()];
  if (/\s+\+\s+/.test(raw)) return raw.split(/\s+\+\s+/).map(part => part.trim()).filter(Boolean);
  return [raw.trim()];
}

function buildEntry(
  entry: ParsedRoutine["days"][number]["warmup"][number],
  dayIndex: number,
  kind: "warmup" | "section",
  sectionLabel: string | null,
  entryIndex: number,
  catalog: readonly RoutineExerciseCandidate[],
): RoutineIREntry {
  const progressionCount = [...entry.raw.matchAll(/\d+\s*[x×]\s*\d+/g)].length;
  const fullPrescription = parseRoutinePrescription(entry.raw);
  let exercises: RoutineIRExercise[];
  if (progressionCount >= 2) {
    const parsedParts = splitExerciseParts(entry.raw, catalog).map(part => ({
      prescription: parseRoutinePrescription(part),
    }));
    exercises = parsedParts.map(item => {
      const resolved = exercisePrefix(item.prescription.instructions, catalog);
      return {
        sourceName: resolved.sourceName,
        normalizedName: normalizeExerciseName(resolved.sourceName),
        resolution: resolved.resolution,
        prescription: item.prescription,
      };
    });
  } else {
    const spans = catalogSpans(entry.raw, catalog);
    const names = spans.length >= 2
      ? spans.map(span => entry.raw.slice(span.start, span.end).trim())
      : fullPrescription.instructions.split(/\s+\+\s+/).map(name => name.trim()).filter(Boolean);
    exercises = names.map(name => {
      const resolved = exercisePrefix(name, catalog);
      return {
        sourceName: resolved.sourceName,
        normalizedName: normalizeExerciseName(resolved.sourceName),
        resolution: resolved.resolution,
        prescription: fullPrescription,
      };
    });
  }
  const prescription = exercises[0]?.prescription ?? fullPrescription;
  const progressions = entry.progressions.map(progression => ({
    week: progression.week,
    sourceText: progression.raw,
    prescription: parseRoutinePrescription(progression.prescription),
  }));
  return {
    key: `day-${dayIndex + 1}:${kind}:${sectionLabel ?? "none"}:${entryIndex + 1}`,
    kind, sectionLabel, sourceText: entry.raw, exercises, prescription, progressions,
    needsCoachReview: exercises.some(exercise => exercise.resolution.status !== "matched"),
  };
}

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
    source: parsed.source, preamble: [...parsed.preamble], days, unclassifiedText,
    needsCoachReview: hasUnresolvedExercise || unclassifiedText.length > 0,
  };
}
