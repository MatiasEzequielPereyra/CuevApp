import type { PlanV2 } from "./types.ts";
import type { RoutineIntermediateRepresentation, RoutineIREntry } from "./routine-ir.ts";
import { normalizeRoutineTextLayout, type RoutinePrescription } from "./interpreter.ts";

export type RoutineAdapterIssue = {
  code: "missing-exercise" | "ambiguous-exercise" | "unclassified-text" | "empty-entry" | "incomplete-prescription" | "preserved-in-note";
  message: string;
  sourceText: string;
  candidateIds?: string[];
  exerciseName?: string;
};

export type FreeTextRoutineOutput = {
  format: "text";
  text: string;
  needsCoachReview: boolean;
  preservedText: string[];
};

export type BlockRoutineOutput = {
  format: "blocks";
  plan: PlanV2 | null;
  needsCoachReview: boolean;
  issues: RoutineAdapterIssue[];
  /** Source fragments not representable as structured block fields. */
  preservedText: string[];
};

export type RoutineIdFactory = () => string;

/**
 * Adds unclassified interpreter fragments to routine observations without
 * changing existing line endings or duplicating already-present whole lines.
 */
export function appendPreservedRoutineNotes(existing: string, notes: readonly string[]): string {
  const lineEnding = existing.includes("\r\n") ? "\r\n" : "\n";
  const existingLines = new Set(existing.split(/\r\n|\n|\r/));
  const additions = [...new Set(notes.map(note => note.trim()).filter(Boolean))]
    .filter(note => !existingLines.has(note));
  if (!additions.length) return existing;
  const separator = existing && !/[\r\n]$/.test(existing) ? lineEnding : "";
  return `${existing}${separator}${additions.join(lineEnding)}`;
}

/** Free-text output preserves coach wording while normalizing explicit day and block boundaries. */
export function toFreeTextRoutineOutput(
  ir: RoutineIntermediateRepresentation,
): FreeTextRoutineOutput {
  return {
    format: "text",
    text: normalizeRoutineTextLayout(ir.source),
    needsCoachReview: ir.needsCoachReview,
    preservedText: [...ir.unclassifiedText],
  };
}

function entryNote(entry: RoutineIREntry, exercise?: RoutineIREntry["exercises"][number]): string {
  const prescription = exercise?.prescription ?? entry.prescription;
  const details: string[] = [];
  const sharedPrescription = entry.exercises.length > 1
    && entry.exercises.every(item => item.prescription === prescription);
  const exercisePrefix = sharedPrescription
    ? entry.exercises.map(item => item.sourceName).join(" + ")
    : exercise?.sourceName ?? entry.exercises.map(item => item.sourceName).join(" + ");
  const instructions = prescription.instructions.startsWith(exercisePrefix)
    ? prescription.instructions.slice(exercisePrefix.length).replace(/^[\s,+-]+/, "").trim()
    : prescription.instructions;
  if (instructions) details.push(instructions);
  if (prescription.rest) details.push(`Descanso: ${prescription.rest.value} ${prescription.rest.unit}`);
  if (prescription.interval) details.push(`Intervalo: cada ${prescription.interval.value} ${prescription.interval.unit}`);
  if (prescription.toFailure) details.push("Al fallo");
  if (prescription.laterality) {
    const label = prescription.laterality === "per_leg" ? "por pierna"
      : prescription.laterality === "per_arm" ? "por brazo" : "por lado";
    details.push(label);
  }
  for (const progression of entry.progressions) details.push(progression.sourceText);
  return details.join(" · ");
}

function storableDuration(duration: NonNullable<RoutinePrescription["duration"]>) {
  if (Number.isInteger(duration.value) && duration.value > 0 && duration.value <= 86400) return duration;
  if (duration.unit === "minutes") {
    const seconds = duration.value * 60;
    const integerSeconds = Math.round(seconds);
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(seconds)) * 4;
    if (integerSeconds > 0 && integerSeconds <= 86400 && Math.abs(seconds - integerSeconds) <= tolerance) {
      return { value: integerSeconds, unit: "seconds" as const };
    }
  }
  return null;
}

/**
 * Converts only catalog-resolved entries. Any missing/ambiguous exercise blocks
 * conversion completely; this prevents placeholder IDs or silent exercise creation.
 * Details unsupported by the current PlanV2 schema remain in notes/preservedText
 * and require coach review before an editor can consume the result.
 */
export function toBlockRoutineOutput(
  ir: RoutineIntermediateRepresentation,
  createId: RoutineIdFactory,
): BlockRoutineOutput {
  const issues: RoutineAdapterIssue[] = [];
  const days = ir.days.map(day => {
    const entries = [
      ...day.warmup,
      ...day.sections.flatMap(section => section.entries),
    ];
    const blocks = entries.flatMap((entry, entryIndex) => {
      if (!entry.exercises.length) {
        issues.push({
          code: "empty-entry",
          message: "La entrada no contiene un ejercicio identificable.",
          sourceText: entry.sourceText,
        });
        return [];
      }

      const unresolved = entry.exercises.filter(exercise => exercise.resolution.status !== "matched");
      for (const exercise of unresolved) {
        const ambiguous = exercise.resolution.status === "ambiguous";
        issues.push({
          code: ambiguous ? "ambiguous-exercise" : "missing-exercise",
          message: ambiguous
            ? `El ejercicio “${exercise.sourceName}” coincide con más de una opción del catálogo.`
            : `El ejercicio “${exercise.sourceName}” no existe en el catálogo.`,
          sourceText: entry.sourceText,
          ...(!ambiguous ? { exerciseName: exercise.sourceName } : {}),
          ...(ambiguous ? { candidateIds: exercise.resolution.candidateIds } : {}),
        });
      }
      if (unresolved.length) return [];

      const sectionName = entry.kind === "warmup"
        ? "Entrada en calor"
        : entry.sectionLabel && /^(?:[A-Z]|\d+|Bloque\s+(?:[A-Z]|\d+))$/i.test(entry.sectionLabel)
          ? `${entry.sectionLabel}.`
          : entry.sectionLabel ?? "Ejercicio";
      const grouped = new Map<number, Array<NonNullable<PlanV2["days"][number]["blocks"][number]["exercises"][number]>>>();
      for (const exercise of entry.exercises) {
        if (exercise.resolution.status !== "matched") continue;
        const prescription = exercise.prescription;
        const duration = prescription.duration ? storableDuration(prescription.duration) : null;
        if (prescription.duration && !duration) {
          issues.push({
            code: "incomplete-prescription",
            message: "La duración debe poder expresarse en segundos o minutos enteros, entre 1 y 86400, sin redondear.",
            sourceText: entry.sourceText,
          });
          continue;
        }
        if (prescription.sets === null || (!prescription.duration && prescription.reps === null)) {
          issues.push({
            code: "incomplete-prescription",
            message: "Faltan series o repeticiones/duración para completar la estructura por bloques.",
            sourceText: entry.sourceText,
          });
        }
        const note = entryNote(entry, exercise);
        if (note) {
          issues.push({
            code: "preserved-in-note",
            message: "Hay indicaciones que se conservaron en la nota del ejercicio y requieren revisión del coach.",
            sourceText: entry.sourceText,
          });
        }
        const base = {
          id: createId(),
          exercise_id: exercise.resolution.exerciseId,
          name: exercise.sourceName,
          note,
        };
        const mapped = duration
          ? { ...base, mode: "time" as const, duration: duration.value, unit: duration.unit }
          : { ...base, mode: "weight" as const, reps: prescription.reps === null ? "" : String(prescription.reps), weight_kg: prescription.weight?.value ?? null };
        const rounds = prescription.sets ?? 1;
        const group = grouped.get(rounds) ?? [];
        group.push(mapped);
        grouped.set(rounds, group);
      }
      const groups = [...grouped.entries()];
      return groups.map(([rounds, exercises], groupIndex) => ({
        id: createId(),
        name: groups.length > 1
          ? `${sectionName} · ${entryIndex + 1}.${groupIndex + 1}`
          : entries.length > 1 ? `${sectionName} · ${entryIndex + 1}` : sectionName,
        rounds,
        exercises,
      }));
    });
    return { id: createId(), name: day.label, blocks };
  });

  if (ir.preamble.length) {
    issues.push({
      code: "unclassified-text",
      message: "Hay texto inicial que no tiene un campo equivalente en la rutina por bloques.",
      sourceText: ir.preamble.join("\n"),
    });
  }
  for (const day of ir.days) {
    if (day.notes.length) {
      issues.push({
        code: "unclassified-text",
        message: `Hay notas sin clasificar en ${day.label}.`,
        sourceText: day.notes.join("\n"),
      });
    }
  }

  const allEntries = ir.days.flatMap(day => [
    ...day.warmup,
    ...day.sections.flatMap(section => section.entries),
  ]);
  if (allEntries.length === 0) {
    issues.push({
      code: "empty-entry",
      message: "No se identificaron ejercicios ni bloques estructurados para convertir.",
      sourceText: ir.source,
    });
  }
  const hasUnresolvedExercise = issues.some(issue =>
    issue.code === "missing-exercise" || issue.code === "ambiguous-exercise" || issue.code === "empty-entry");
  const hasInvalidDuration = allEntries.some(entry => entry.exercises.some(exercise =>
    exercise.prescription.duration && !storableDuration(exercise.prescription.duration)));
  const preservedText = [...new Set([
    ...ir.unclassifiedText,
    ...allEntries.flatMap(entry => {
      const unresolved = entry.exercises.length === 0
        || entry.exercises.some(exercise => exercise.resolution.status !== "matched");
      return [
        ...(unresolved ? [entry.sourceText] : []),
        ...entry.exercises.map(exercise => entryNote(entry, exercise)).filter(Boolean),
      ];
    }),
  ])];

  return {
    format: "blocks",
    plan: hasUnresolvedExercise || hasInvalidDuration ? null : { version: 2, days },
    needsCoachReview: ir.needsCoachReview || issues.length > 0,
    issues,
    preservedText,
  };
}
