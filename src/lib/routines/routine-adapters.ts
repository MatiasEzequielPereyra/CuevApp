import type { PlanV2 } from "./types.ts";
import type { RoutineIntermediateRepresentation, RoutineIREntry } from "./routine-ir.ts";
import { parseRoutinePrescription, type RoutinePrescription } from "./interpreter.ts";

export type RoutineAdapterIssue = {
  code: "missing-exercise" | "ambiguous-exercise" | "unclassified-text" | "empty-entry" | "incomplete-prescription" | "preserved-in-note";
  message: string;
  sourceText: string;
  candidateIds?: string[];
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

/** Free-text output is intentionally lossless: coach wording and line breaks stay untouched. */
export function toFreeTextRoutineOutput(
  ir: RoutineIntermediateRepresentation,
): FreeTextRoutineOutput {
  return {
    format: "text",
    text: ir.source,
    needsCoachReview: ir.needsCoachReview,
    preservedText: [...ir.unclassifiedText],
  };
}

function entryNote(entry: RoutineIREntry): string {
  const prescription = entry.prescription;
  const details: string[] = [];
  const exercisePrefix = entry.exercises.map(exercise => exercise.sourceName).join(" + ");
  const instructions = prescription.instructions.startsWith(exercisePrefix)
    ? prescription.instructions.slice(exercisePrefix.length).replace(/^[\s,+-]+/, "").trim()
    : prescription.instructions;
  if (instructions) details.push(instructions);
  if (prescription.duration) {
    if (prescription.reps !== null) details.push(`${prescription.reps} repeticiones`);
    if (prescription.weight) details.push(`${prescription.weight.value} kg`);
  }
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
  const preserved = new Set(ir.unclassifiedText);
  let incompatible = false;
  const days = ir.days.map(day => {
    const entries = [
      ...day.warmup,
      ...day.sections.flatMap(section => section.entries),
    ];
    const blocks = entries.flatMap((entry, entryIndex) => {
      if (!entry.exercises.length) {
        preserved.add(entry.sourceText);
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
          ...(ambiguous ? { candidateIds: exercise.resolution.candidateIds } : {}),
        });
      }
      if (unresolved.length) {
        preserved.add(entry.sourceText);
        return [];
      }

      // A single trailing prescription is shared ("Press + Remo 3x10").
      // Explicit prescriptions belong to their own exercise within the block.
      const parts = entry.sourceText.split(/\s+\+\s+/).map(parseRoutinePrescription);
      const individual = parts.slice(0, -1).some(p =>
        p.sets !== null || p.weight || p.duration || p.rest || p.interval || p.laterality || p.toFailure);
      const rounds = entry.prescription.sets;
      if (individual && (parts.length !== entry.exercises.length || !rounds ||
          parts.some(part => part.sets !== rounds))) {
        incompatible = true;
        preserved.add(entry.sourceText);
        issues.push({
          code: "incomplete-prescription",
          message: "Indicá las mismas vueltas para cada ejercicio del bloque o separalos en líneas distintas.",
          sourceText: entry.sourceText,
        });
        return [];
      }

      const exercises = entry.exercises.map((exercise, index) => {
        if (exercise.resolution.status !== "matched") return null;
        const prescription = individual ? parts[index]! : entry.prescription;
        const duration = prescription.duration ? storableDuration(prescription.duration) : null;
        if (prescription.duration && !duration) {
          incompatible = true;
          preserved.add(entry.sourceText);
          issues.push({
            code: "incomplete-prescription",
            message: "La duración debe poder expresarse en segundos o minutos enteros, entre 1 y 86400, sin redondear.",
            sourceText: entry.sourceText,
          });
          return null;
        }
        if (prescription.sets === null || (!duration && prescription.reps === null)) {
          issues.push({
            code: "incomplete-prescription",
            message: "Faltan series o repeticiones/duración para completar la estructura por bloques.",
            sourceText: entry.sourceText,
          });
        }

        const note = entryNote(individual ? { ...entry, exercises: [exercise], prescription } : entry);
        if (note) {
          preserved.add(note);
          if (individual || index === 0) issues.push({
            code: "preserved-in-note",
            message: "Hay indicaciones que se conservaron en la nota del ejercicio y requieren revisión del coach.",
            sourceText: individual ? prescription.raw : entry.sourceText,
          });
        }
        const base = {
          id: createId(),
          exercise_id: exercise.resolution.exerciseId,
          name: exercise.sourceName,
          note,
        };
        return duration
          ? {
              ...base,
              mode: "time" as const,
              duration: duration.value,
              unit: duration.unit,
            }
          : {
              ...base,
              mode: "weight" as const,
              reps: prescription.reps === null ? "" : String(prescription.reps),
              weight_kg: prescription.weight?.value ?? null,
            };
      }).filter((exercise): exercise is NonNullable<typeof exercise> => exercise !== null);

      const sectionName = entry.kind === "warmup"
        ? "Entrada en calor"
        : entry.sectionLabel ?? "Ejercicio";
      const blockName = entries.length > 1 ? `${sectionName} · ${entryIndex + 1}` : sectionName;
      return [{
        id: createId(),
        name: blockName,
        rounds: rounds ?? 1,
        exercises,
      }];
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
  const preservedText = [...preserved];

  return {
    format: "blocks",
    plan: hasUnresolvedExercise || incompatible ? null : { version: 2, days },
    needsCoachReview: ir.needsCoachReview || issues.length > 0,
    issues,
    preservedText,
  };
}
