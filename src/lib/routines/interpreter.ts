/**
 * Shared exercise-catalog matching and structural parsing primitives.
 *
 * Parsing is deliberately conservative: it preserves source text, never
 * invents exercises, and keeps uncertain separators attached to their line.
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

export type RoutineProgressionLine = {
  week: number;
  prescription: string;
  raw: string;
};

export type RoutineExerciseLine = {
  raw: string;
  /** Names separated by "+" are kept together as one paired/grouped entry. */
  exerciseNames: string[];
  progressions: RoutineProgressionLine[];
};

export type RoutineSection = {
  label: string;
  entries: RoutineExerciseLine[];
};

export type RoutineDay = {
  label: string;
  warmup: RoutineExerciseLine[];
  sections: RoutineSection[];
  /** Lines that could not safely be assigned to warm-up or a lettered section. */
  notes: string[];
};

export type ParsedRoutine = {
  days: RoutineDay[];
  /** Content before the first explicit day heading. */
  preamble: string[];
  /** Original input is retained for faithful free-text rendering and review. */
  source: string;
};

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

function isDayHeading(line: string): boolean {
  return /^d[ií]a\s+(?:\d+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/i.test(line.trim());
}

function isWarmupLine(line: string): boolean {
  return /^(?:eec|ec|entrada\s+en\s+calor)\b\s*[:：-]?/i.test(line.trim());
}

function isCoachNoteLine(line: string): boolean {
  return /^(?:nota|observaci[oó]n|indicaci[oó]n(?:es)?)\s*:/i.test(line.trim());
}

function readWarmupContent(line: string): string {
  return line.trim().replace(/^(?:eec|ec|entrada\s+en\s+calor)\b\s*[:：-]?\s*/i, "");
}

function readSectionHeading(line: string): { label: string; content: string } | null {
  const value = line.trim();
  const patterns: Array<{ expression: RegExp; label: (match: RegExpMatchArray) => string; content: (match: RegExpMatchArray) => string }> = [
    { expression: /^([A-Z])\s*[.)\-:]\s*(.*)$/i, label: match => match[1]!.toUpperCase(), content: match => match[2]!.trim() },
    { expression: /^(\d+)\s*[.)\-:]\s*(.*)$/i, label: match => match[1]!, content: match => match[2]!.trim() },
    { expression: /^(Bloque\s+(?:[A-Z]|\d+))\s*[.)\-:]?\s*(.*)$/i, label: match => match[1]!.replace(/\s+/g, " "), content: match => match[2]!.trim() },
    { expression: /^([A-Z]|\d+)\s+(.+)$/i, label: match => match[1]!.toUpperCase(), content: match => match[2]!.trim() },
    { expression: /^([A-Z]|\d+)$/i, label: match => match[1]!.toUpperCase(), content: () => "" },
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern.expression);
    if (match) return { label: pattern.label(match), content: pattern.content(match) };
  }
  return null;
}

function parseProgression(line: string): RoutineProgressionLine | null {
  const match = line.trim().match(/^semana\s+(\d+)\b\s*(?:(?:l(?=\s)|[|:=-])\s*)?(.*)$/i);
  if (!match) return null;
  return { week: Number(match[1]), prescription: match[2]!.trim(), raw: line.trim() };
}

/** Splits only explicit "+" pairings; other separators remain contextual. */
function parseExerciseLine(raw: string): RoutineExerciseLine {
  return {
    raw: raw.trim(),
    exerciseNames: raw.split(/\s+\+\s+/).map(part => part.trim()).filter(Boolean),
    progressions: [],
  };
}



export type RoutinePrescription = {
  raw: string;
  sets: number | null;
  reps: number | null;
  duration: { value: number; unit: "seconds" | "minutes" } | null;
  weight: { value: number; unit: "kg" } | null;
  rest: { value: number; unit: "seconds" | "minutes" } | null;
  interval: { value: number; unit: "seconds" | "minutes" } | null;
  toFailure: boolean;
  laterality: "per_leg" | "per_arm" | "per_side" | null;
  instructions: string;
};

function parseTimeValue(value: string, unit: string): { value: number; unit: "seconds" | "minutes" } {
  const normalizedUnit = unit.toLocaleLowerCase("es");
  const isMinutes = /^(?:m|min|mins|minuto|minutos)$/.test(normalizedUnit);
  return { value: Number(value.replace(",", ".")), unit: isMinutes ? "minutes" : "seconds" };
}

/**
 * Extracts common training prescription fields without changing the source.
 * Ambiguous or unsupported wording remains in instructions for coach review.
 */
export function parseRoutinePrescription(raw: string): RoutinePrescription {
  let remaining = raw;
  let sets: number | null = null;
  let reps: number | null = null;
  let duration: RoutinePrescription["duration"] = null;
  let weight: RoutinePrescription["weight"] = null;
  let rest: RoutinePrescription["rest"] = null;
  let interval: RoutinePrescription["interval"] = null;
  let toFailure = false;
  let laterality: RoutinePrescription["laterality"] = null;

  // Extract labelled times first so a rest or interval is not mistaken for
  // an exercise duration. Keep compact timed rounds as one complete token.
  const intervalMatch = remaining.match(/\bcada\s+(\d+(?:[.,]\d+)?)\s*(seg(?:undos?)?|s|min(?:utos?)?)\b(?!\s*[-–—/]\s*\d)/i);
  if (intervalMatch) {
    interval = parseTimeValue(intervalMatch[1]!, intervalMatch[2]!);
    remaining = remaining.replace(intervalMatch[0], " ");
  }
  const restMatch = remaining.match(/\b(?:descanso|pausa|rest)\s*(?:de\s*)?(\d+(?:[.,]\d+)?)\s*(seg(?:undos?)?|s|min(?:utos?)?)\b(?!\s*[-–—/]\s*\d)/i);
  if (restMatch) {
    rest = parseTimeValue(restMatch[1]!, restMatch[2]!);
    remaining = remaining.replace(restMatch[0], " ");
  }

  const timedRounds = remaining.match(/(?<![\p{L}\p{N}.,+−–—-])(\d+)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(seg(?:undos?)?|s|min(?:utos?)?)\b(?!\s*[-–—/]\s*\d)/iu);
  const setRepMatch = remaining.match(/(?<![\p{L}\p{N}.,+−–—-])(\d+)\s*[x×]\s*(\d+)(?![\p{L}\p{N}.,])(?!\s*(?:[-–—/]\s*\d|(?:seg(?:undos?)?|s|min(?:utos?)?)\b))/iu);
  if (timedRounds) {
    sets = Number(timedRounds[1]);
    duration = parseTimeValue(timedRounds[2]!, timedRounds[3]!);
    remaining = remaining.replace(timedRounds[0], " ");
  } else if (setRepMatch) {
    sets = Number(setRepMatch[1]);
    reps = Number(setRepMatch[2]);
    remaining = remaining.replace(setRepMatch[0], " ");
  }

  if (!duration) {
    const durationMatch = [...remaining.matchAll(/(?<![\p{L}\p{N}.,+−–—-])(\d+(?:[.,]\d+)?)\s*(seg(?:undos?)?|s|min(?:utos?)?)\b(?!\s*[-–—/]\s*\d)/giu)]
      .find(match => !/(?:[x×]|[-–—/]|cada|descanso|pausa|rest)(?:\s+de)?\s*$/iu.test(remaining.slice(0, match.index)));
    if (durationMatch) {
      duration = parseTimeValue(durationMatch[1]!, durationMatch[2]!);
      remaining = remaining.replace(durationMatch[0], " ");
    }
  }

  const weightMatch = remaining.match(/\b(?:con\s*)?(\d+(?:[.,]\d+)?)\s*(kg|kilos?)\b/i);
  if (weightMatch) {
    weight = { value: Number(weightMatch[1]!.replace(",", ".")), unit: "kg" };
    remaining = remaining.replace(weightMatch[0], " ");
  }

  if (/\b(?:al\s+)?fallo\b/i.test(remaining) && !/\b(?:no|sin|evitar)\b[^,;|]*\bfallo\b/i.test(remaining)) {
    toFailure = true;
    remaining = remaining.replace(/\b(?:al\s+)?fallo\b/ig, " ");
  }

  if (/\bx\s*(?:pierna|piernas)\b/i.test(remaining)) {
    laterality = "per_leg";
    remaining = remaining.replace(/\bx\s*(?:pierna|piernas)\b/ig, " ");
  } else if (/\bx\s*(?:brazo|brazos)\b/i.test(remaining)) {
    laterality = "per_arm";
    remaining = remaining.replace(/\bx\s*(?:brazo|brazos)\b/ig, " ");
  } else if (/\bx\s*(?:lado|lados)\b/i.test(remaining)) {
    laterality = "per_side";
    remaining = remaining.replace(/\bx\s*(?:lado|lados)\b/ig, " ");
  }

  return {
    raw, sets, reps, duration, weight, rest, interval, toFailure, laterality,
    instructions: remaining.replace(/\s+/g, " ").replace(/^[\s,;|:+-]+|[\s,;|:+-]+$/g, "").trim(),
  };
}

/**
 * Restores structural line breaks when speech recognition returns a complete
 * routine as one paragraph. It only splits explicit day/block markers.
 */
export function normalizeRoutineTextLayout(source: string): string {
  return source
    .replace(/[ \t]+(?=D[ií]a\s+(?:\d+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b)/gi, "\n")
    .replace(/(^|\n)(D[ií]a\s+(?:\d+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez))[ \t]+(?=\S)/gi, "$1$2\n")
    .replace(/([^\n])[ \t]+(?=(?:[A-Z]\s*[.)\-:]|\d+\s*[.)\-:]|[Bb][Ll][Oo][Qq][Uu][Ee]\s+(?:[A-Z]|\d+))[ \t]+)/g, "$1\n")
    .replace(/^(?:([A-C])|(\d+)|([Bb][Ll][Oo][Qq][Uu][Ee]\s+(?:[A-Z]|\d+)))(?:[ \t]+(.+))?$/gm,
      (_line, letter: string | undefined, number: string | undefined, namedBlock: string | undefined, rest: string | undefined) =>
        (letter ?? number ?? namedBlock) + "." + (rest ? " " + rest.trim() : ""));
}

/**
 * Parses only the outer routine structure. Prescription extraction and catalog
 * matching are independent primitives; adapters are intentionally out of scope.
 * The original source is preserved; normalized line breaks are used only for structure.
 */
export function parseRoutineStructure(source: string): ParsedRoutine {
  const result: ParsedRoutine = { days: [], preamble: [], source };
  let currentDay: RoutineDay | null = null;
  let currentSection: RoutineSection | null = null;
  let warmupActive = false;
  const lastEntry: { current: RoutineExerciseLine | null } = { current: null };

  const ensureDay = (): RoutineDay => {
    if (currentDay) return currentDay;
    currentDay = { label: "Día 1", warmup: [], sections: [], notes: [] };
    result.days.push(currentDay);
    return currentDay;
  };

  const addEntry = (raw: string, target: RoutineExerciseLine[]): void => {
    const progression = parseProgression(raw);
    if (progression) {
      if (lastEntry.current) lastEntry.current.progressions.push(progression);
      else ensureDay().notes.push(raw);
      return;
    }
    const entry = parseExerciseLine(raw);
    target.push(entry);
    lastEntry.current = entry;
  };

  for (const originalLine of normalizeRoutineTextLayout(source).split(/\r?\n/)) {
    const line = originalLine.trim();
    if (!line) continue;

    if (isDayHeading(line)) {
      currentDay = { label: line.replace(/\s+/g, " "), warmup: [], sections: [], notes: [] };
      result.days.push(currentDay);
      currentSection = null;
      warmupActive = false;
      lastEntry.current = null;
      continue;
    }

    if (!currentDay) {
      if (isWarmupLine(line) || readSectionHeading(line)) ensureDay();
      else {
        result.preamble.push(line);
        continue;
      }
    }

    const day = ensureDay();
    if (isWarmupLine(line)) {
      currentSection = null;
      warmupActive = true;
      lastEntry.current = null;
      const warmupContent = readWarmupContent(line);
      if (warmupContent) {
        // "l" is a warm-up list separator only in this explicit context.
        const parts = warmupContent.split(/\s+(?:l|\|)\s+/i).map(part => part.trim()).filter(Boolean);
        for (const part of parts) addEntry(part, day.warmup);
      }
      continue;
    }

    if (isCoachNoteLine(line)) {
      day.notes.push(line);
      lastEntry.current = null;
      continue;
    }

    const heading = readSectionHeading(line);
    if (heading) {
      warmupActive = false;
      currentSection = { label: heading.label, entries: [] };
      day.sections.push(currentSection);
      lastEntry.current = null;
      if (heading.content) addEntry(heading.content, currentSection.entries);
      continue;
    }

    if (currentSection) {
      addEntry(line, currentSection.entries);
    } else if (warmupActive) {
      addEntry(line, day.warmup);
    } else {
      const progression = parseProgression(line);
      if (progression && lastEntry.current) lastEntry.current.progressions.push(progression);
      else {
        day.notes.push(line);
        lastEntry.current = null;
      }
    }
  }

  return result;
}
