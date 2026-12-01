/**
 * Shared exercise-catalog matching primitives for the routine interpreter.
 *
 * This module deliberately does not create exercises or guess fuzzy matches:
 * callers must present missing/ambiguous references for coach confirmation.
 */
export type RoutineExerciseCandidate = {
  id: string;
  name: string;
  aliases?: readonly string[];
};

export type ExerciseResolution =
  | { status: "matched"; exerciseId: string; matchedBy: "name" | "alias"; candidateIds: string[] }
  | { status: "ambiguous"; exerciseId: null; matchedBy: null; candidateIds: string[] }
  | { status: "missing"; exerciseId: null; matchedBy: null; candidateIds: [] };

/** Normalizes accents, case, punctuation and whitespace for catalog comparisons. */
export function normalizeExerciseName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Resolves a spoken/written exercise label against the current catalog.
 * Exact canonical names take precedence over aliases. Duplicate matches are
 * reported as ambiguous instead of selecting an arbitrary exercise.
 */
export function resolveExerciseReference(
  reference: string,
  catalog: readonly RoutineExerciseCandidate[],
): ExerciseResolution {
  const normalized = normalizeExerciseName(reference);
  if (!normalized) return { status: "missing", exerciseId: null, matchedBy: null, candidateIds: [] };

  const canonical = catalog.filter(exercise => normalizeExerciseName(exercise.name) === normalized);
  const matches = canonical.length > 0
    ? canonical
    : catalog.filter(exercise => (exercise.aliases ?? []).some(alias => normalizeExerciseName(alias) === normalized));

  const candidateIds = [...new Set(matches.map(exercise => exercise.id))];
  if (candidateIds.length === 0) {
    return { status: "missing", exerciseId: null, matchedBy: null, candidateIds: [] };
  }
  if (candidateIds.length > 1) {
    return { status: "ambiguous", exerciseId: null, matchedBy: null, candidateIds };
  }
  return {
    status: "matched",
    exerciseId: candidateIds[0]!,
    matchedBy: canonical.length > 0 ? "name" : "alias",
    candidateIds,
  };
}
