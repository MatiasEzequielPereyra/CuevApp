import {
  normalizeExerciseName,
  resolveExerciseReference,
  type ExerciseResolution,
  type RoutineExerciseCandidate,
} from "./interpreter.ts";
import type { RoutineMention } from "./mentions.ts";

export type RoutineTextMatch = {
  sourceName: string;
  start: number;
  end: number;
  resolution: ExerciseResolution;
};

/**
 * Finds exact catalog names in arbitrary coach text. Matching is accent- and
 * punctuation-insensitive, but requires whole phrase boundaries; it never
 * fuzzy-guesses. Offsets use Unicode code points, matching RoutineMention.
 */
export function findRoutineTextMatches(
  source: string,
  catalog: readonly RoutineExerciseCandidate[],
  excludedRanges: Array<{ start: number; end: number }> = [],
): RoutineTextMatch[] {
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
  const matches: RoutineTextMatch[] = [];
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
        if (start !== undefined && end !== undefined
          && !excludedRanges.some(range => start < range.end && end > range.start)) {
          const sourceName = sourceCharacters.slice(start, end).join("");
          matches.push({
            sourceName,
            start,
            end,
            resolution: resolveExerciseReference(sourceName, catalog),
          });
        }
      }
      cursor = index + 1;
    }
  }

  matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const selected: RoutineTextMatch[] = [];
  for (const match of matches) {
    if (selected.some(item => match.start < item.end && match.end > item.start)) continue;
    selected.push(match);
  }
  return selected;
}

export function buildRoutineTextMentions(
  matches: readonly RoutineTextMatch[],
  existing: readonly RoutineMention[],
): RoutineMention[] {
  const result = [...existing];
  for (const match of matches) {
    if (match.resolution.status !== "matched") continue;
    if (result.some(item => match.start < item.end && match.end > item.start)) continue;
    result.push({
      exercise_id: match.resolution.exerciseId,
      start: match.start,
      end: match.end,
      text: match.sourceName,
    });
  }
  return result.sort((a, b) => a.start - b.start);
}
