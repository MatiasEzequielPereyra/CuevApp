import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeExerciseName,
  parseRoutinePrescription,
  parseRoutineStructure,
  resolveExerciseReference,
  normalizeRoutineTextLayout,
} from "../src/lib/routines/interpreter.ts";
import { parseRoutineIntermediateRepresentation } from "../src/lib/routines/routine-ir.ts";

const catalog = [
  { id: "bench", name: "Banco plano con barra", aliases: ["press banca barra", "bench press"] },
  { id: "squat", name: "Sentadilla con barra", aliases: ["back squat"] },
];

test("normalizes accents, punctuation, casing and repeated whitespace", () => {
  assert.equal(normalizeExerciseName("  SENTADÍLLA---CON   BARRA "), "sentadilla con barra");
});

test("matches canonical exercise names independent of formatting", () => {
  assert.deepEqual(resolveExerciseReference("banco PLANO con barra", catalog), {
    status: "matched", exerciseId: "bench", matchedBy: "name", candidateIds: ["bench"],
  });
});

test("matches explicit catalog aliases", () => {
  assert.deepEqual(resolveExerciseReference("Press banca barra", catalog), {
    status: "matched", exerciseId: "bench", matchedBy: "alias", candidateIds: ["bench"],
  });
});

test("does not silently choose between duplicate alias matches", () => {
  const duplicate = [...catalog, { id: "other", name: "Press horizontal", aliases: ["press banca barra"] }];
  assert.deepEqual(resolveExerciseReference("press banca barra", duplicate), {
    status: "ambiguous", exerciseId: null, matchedBy: null, candidateIds: ["bench", "other"],
  });
});

test("returns missing for unknown or empty references without fuzzy guessing", () => {
  assert.deepEqual(resolveExerciseReference("Cortos", catalog), {
    status: "missing", exerciseId: null, matchedBy: null, candidateIds: [],
  });
  assert.deepEqual(resolveExerciseReference("   ", catalog), {
    status: "missing", exerciseId: null, matchedBy: null, candidateIds: [],
  });
});

test("parses day headings, warm-up abbreviation and lettered sections", () => {
  const source = [
    "Día 1",
    "Eec: movilidad de cadera l plancha 3x30seg",
    "A. Banco plano con barra",
    "B. Press militar",
    "Día 2",
    "A. Sentadilla con barra",
  ].join("\n");
  const parsed = parseRoutineStructure(source);

  assert.equal(parsed.days.length, 2);
  assert.equal(parsed.days[0].label, "Día 1");
  assert.deepEqual(parsed.days[0].warmup.map(entry => entry.raw), [
    "movilidad de cadera",
    "plancha 3x30seg",
  ]);
  assert.equal(parsed.days[0].sections[0].label, "A");
  assert.equal(parsed.days[0].sections[0].entries[0].raw, "Banco plano con barra");
  assert.equal(parsed.days[0].sections[1].label, "B");
  assert.equal(parsed.days[1].sections[0].entries[0].raw, "Sentadilla con barra");
  assert.equal(parsed.source, source);
});

test("keeps plus-connected exercises together as one paired entry", () => {
  const parsed = parseRoutineStructure("Día 1\nA. Press militar + vuelos laterales");
  assert.deepEqual(parsed.days[0].sections[0].entries[0].exerciseNames, [
    "Press militar",
    "vuelos laterales",
  ]);
  assert.equal(parsed.days[0].sections[0].entries.length, 1);
});

test("attaches weekly progressions to the preceding exercise without splitting on l", () => {
  const parsed = parseRoutineStructure([
    "Día 1",
    "A. Banco plano con barra",
    "SEMANA 1 l 4x4",
    "SEMANA 2 l 4x5",
    "SEMANA 3 l 4x6",
    "B. Press militar",
  ].join("\n"));
  const exercise = parsed.days[0].sections[0].entries[0];

  assert.equal(exercise.raw, "Banco plano con barra");
  assert.deepEqual(exercise.progressions.map(item => ({
    week: item.week,
    prescription: item.prescription,
  })), [
    { week: 1, prescription: "4x4" },
    { week: 2, prescription: "4x5" },
    { week: 3, prescription: "4x6" },
  ]);
  assert.equal(parsed.days[0].sections[1].entries[0].raw, "Press militar");
});

test("preserves unclassified lines as day notes instead of discarding them", () => {
  const parsed = parseRoutineStructure("Día 1\nRealizar movilidad antes de comenzar");
  assert.deepEqual(parsed.days[0].notes, ["Realizar movilidad antes de comenzar"]);
});

test("keeps multiline warm-up entries in the warm-up until the next section", () => {
  const parsed = parseRoutineStructure([
    "Día 1",
    "Eec",
    "Movilidad de cadera",
    "Plancha 3x30seg",
    "A. Banco plano con barra",
  ].join("\n"));

  assert.deepEqual(parsed.days[0].warmup.map(entry => entry.raw), [
    "Movilidad de cadera",
    "Plancha 3x30seg",
  ]);
  assert.equal(parsed.days[0].sections[0].entries[0].raw, "Banco plano con barra");
});

test("uses pipe as a warm-up separator only inside the warm-up section", () => {
  const parsed = parseRoutineStructure([
    "Día 1",
    "Eec: movilidad | plancha",
    "A. Banco plano | 4x8",
  ].join("\n"));

  assert.deepEqual(parsed.days[0].warmup.map(entry => entry.raw), [
    "movilidad",
    "plancha",
  ]);
  assert.equal(parsed.days[0].sections[0].entries[0].raw, "Banco plano | 4x8");
});

test("extracts sets, reps, weight, rest, failure and laterality", () => {
  const parsed = parseRoutinePrescription("Estocadas búlgaras OH 4x8 con 20kg x pierna al fallo descanso 90seg");
  assert.equal(parsed.sets, 4);
  assert.equal(parsed.reps, 8);
  assert.deepEqual(parsed.weight, { value: 20, unit: "kg" });
  assert.deepEqual(parsed.rest, { value: 90, unit: "seconds" });
  assert.equal(parsed.toFailure, true);
  assert.equal(parsed.laterality, "per_leg");
  assert.equal(parsed.instructions, "Estocadas búlgaras OH");
});

test("interprets timed rounds such as 3x45seg as duration, not repetitions", () => {
  const parsed = parseRoutinePrescription("Plancha 3x45seg");
  assert.equal(parsed.sets, 3);
  assert.equal(parsed.reps, null);
  assert.deepEqual(parsed.duration, { value: 45, unit: "seconds" });
  assert.equal(parsed.instructions, "Plancha");
});

test("keeps interval cadence separate from rest and supports minute units", () => {
  const parsed = parseRoutinePrescription("Peso muerto 4x4 cada 2 min descanso 3min");
  assert.equal(parsed.sets, 4);
  assert.equal(parsed.reps, 4);
  assert.deepEqual(parsed.interval, { value: 2, unit: "minutes" });
  assert.deepEqual(parsed.rest, { value: 3, unit: "minutes" });
});

test("preserves unrecognized prescription wording for coach review", () => {
  const parsed = parseRoutinePrescription("ChinUps BANDA 3x6 controlando la bajada");
  assert.equal(parsed.sets, 3);
  assert.equal(parsed.reps, 6);
  assert.equal(parsed.instructions, "ChinUps BANDA controlando la bajada");
});

test("parses spaced and compact timed rounds without leaving a dangling multiplier", () => {
  for (const [input, value, unit] of [
    ["Plancha 3 x 45 seg", 45, "seconds"],
    ["Plancha 3×1,5min", 1.5, "minutes"],
  ]) {
    const parsed = parseRoutinePrescription(input);
    assert.equal(parsed.sets, 3);
    assert.equal(parsed.reps, null);
    assert.deepEqual(parsed.duration, { value, unit });
    assert.equal(parsed.instructions, "Plancha");
  }
});

test("distinguishes timed rounds, interval cadence and rest", () => {
  const parsed = parseRoutinePrescription("Plancha 3x45seg cada 2min pausa de 30seg");
  assert.equal(parsed.sets, 3);
  assert.equal(parsed.reps, null);
  assert.deepEqual(parsed.duration, { value: 45, unit: "seconds" });
  assert.deepEqual(parsed.interval, { value: 2, unit: "minutes" });
  assert.deepEqual(parsed.rest, { value: 30, unit: "seconds" });
  assert.equal(parsed.instructions, "Plancha");
});

test("preserves unsupported repetition ranges and negative failure instructions", () => {
  const parsed = parseRoutinePrescription("Press 3x8-10 sin fallo");
  assert.equal(parsed.sets, null);
  assert.equal(parsed.reps, null);
  assert.equal(parsed.toFailure, false);
  assert.equal(parsed.instructions, "Press 3x8-10 sin fallo");
});

test("does not attach an orphan progression to the previous section when warmup restarts", () => {
  const parsed = parseRoutineStructure("Día 1\nA. Press\nEec\nSEMANA 1 l 3x5\nPlancha");
  assert.equal(parsed.days[0].sections[0].entries[0].progressions.length, 0);
  assert.deepEqual(parsed.days[0].notes, ["SEMANA 1 l 3x5"]);
  assert.equal(parsed.days[0].warmup[0].raw, "Plancha");
});

test("keeps progression wording beginning with l when it is not a delimiter", () => {
  const parsed = parseRoutineStructure("Día 1\nA. Press\nSEMANA 1 lento");
  assert.equal(parsed.days[0].sections[0].entries[0].progressions[0].prescription, "lento");
});

test("canonical names take precedence over a conflicting alias", () => {
  const candidates = [
    { id: "canonical", name: "Press militar" },
    { id: "alias", name: "Press sentado", aliases: ["Press militar"] },
  ];
  assert.deepEqual(resolveExerciseReference("PRESS MILITAR", candidates), {
    status: "matched", exerciseId: "canonical", matchedBy: "name", candidateIds: ["canonical"],
  });
});

test("duplicate normalized canonical names require coach review", () => {
  const candidates = [
    { id: "a", name: "Press militar" },
    { id: "b", name: "Press-militar" },
  ];
  assert.deepEqual(resolveExerciseReference("press militar", candidates), {
    status: "ambiguous", exerciseId: null, matchedBy: null, candidateIds: ["a", "b"],
  });
});

test("builds a format-neutral IR with catalog identity and structured prescription", () => {
  const source = "Día 1\nA. Banco plano con barra 4x8 con 40kg descanso 90seg";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const entry = ir.days[0].sections[0].entries[0];

  assert.equal(ir.source, source);
  assert.equal(entry.sourceText, "Banco plano con barra 4x8 con 40kg descanso 90seg");
  assert.deepEqual(entry.exercises.map(item => ({
    sourceName: item.sourceName,
    exerciseId: item.resolution.status === "matched" ? item.resolution.exerciseId : null,
  })), [{ sourceName: "Banco plano con barra", exerciseId: "bench" }]);
  assert.equal(entry.prescription.sets, 4);
  assert.equal(entry.prescription.reps, 8);
  assert.deepEqual(entry.prescription.weight, { value: 40, unit: "kg" });
  assert.deepEqual(entry.prescription.rest, { value: 90, unit: "seconds" });
  assert.equal(entry.needsCoachReview, false);
  assert.equal(ir.needsCoachReview, false);
});

test("keeps paired exercises as one entry and applies the shared prescription", () => {
  const pairedCatalog = [
    ...catalog,
    { id: "military", name: "Press militar" },
    { id: "lateral", name: "Vuelos laterales" },
  ];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nA. Press militar + vuelos laterales 3x12",
    pairedCatalog,
  );
  const entry = ir.days[0].sections[0].entries[0];

  assert.equal(entry.exercises.length, 2);
  assert.deepEqual(entry.exercises.map(item => item.resolution.status), ["matched", "matched"]);
  assert.equal(entry.prescription.sets, 3);
  assert.equal(entry.prescription.reps, 12);
  assert.equal(ir.needsCoachReview, false);
});

test("flags missing and ambiguous catalog matches without choosing or creating exercises", () => {
  const ambiguousCatalog = [
    ...catalog,
    { id: "bench-alt", name: "Press horizontal", aliases: ["press banca barra"] },
  ];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nA. Press banca barra 3x8\nB. Ejercicio inventado 4x10",
    ambiguousCatalog,
  );
  const [ambiguous, missing] = ir.days[0].sections.map(section => section.entries[0]);

  assert.equal(ambiguous.exercises[0].resolution.status, "ambiguous");
  assert.equal(missing.exercises[0].resolution.status, "missing");
  assert.equal(ambiguous.needsCoachReview, true);
  assert.equal(missing.needsCoachReview, true);
  assert.equal(ir.needsCoachReview, true);
});

test("maps weekly progressions to parsed prescriptions while preserving their wording", () => {
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nA. Banco plano con barra\nSEMANA 1 l 4x4\nSEMANA 2 l 4x6",
    catalog,
  );
  const entry = ir.days[0].sections[0].entries[0];

  assert.deepEqual(entry.progressions.map(item => ({
    week: item.week,
    sets: item.prescription.sets,
    reps: item.prescription.reps,
    sourceText: item.sourceText,
  })), [
    { week: 1, sets: 4, reps: 4, sourceText: "SEMANA 1 l 4x4" },
    { week: 2, sets: 4, reps: 6, sourceText: "SEMANA 2 l 4x6" },
  ]);
});

test("preserves preamble and unclassified notes and requests coach review", () => {
  const source = "Objetivo: fuerza\nDía 1\nRecordar movilidad de hombros";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);

  assert.deepEqual(ir.preamble, ["Objetivo: fuerza"]);
  assert.deepEqual(ir.days[0].notes, ["Recordar movilidad de hombros"]);
  assert.deepEqual(ir.unclassifiedText, ["Objetivo: fuerza", "Recordar movilidad de hombros"]);
  assert.equal(ir.source, source);
  assert.equal(ir.needsCoachReview, true);
});

test("keeps warm-up entries separate from lettered sections in the IR", () => {
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nEec: movilidad de cadera l plancha 3x30seg\nA. Banco plano con barra",
    catalog,
  );

  assert.equal(ir.days[0].warmup.length, 2);
  assert.equal(ir.days[0].warmup[1].prescription.duration?.value, 30);
  assert.equal(ir.days[0].warmup[1].prescription.sets, 3);
  assert.equal(ir.days[0].sections[0].entries[0].exercises[0].resolution.status, "matched");
});

import {
  appendPreservedRoutineNotes,
  toBlockRoutineOutput,
  toFreeTextRoutineOutput,
} from "../src/lib/routines/routine-adapters.ts";

test("free-text adapter preserves the exact source, including formatting and line breaks", () => {
  const source = "Objetivo: fuerza\n\nDía 1\nA. Banco plano con barra 4x8";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const output = toFreeTextRoutineOutput(ir);

  assert.equal(output.format, "text");
  assert.equal(output.text, source);
  assert.deepEqual(output.preservedText, ["Objetivo: fuerza"]);
  assert.equal(output.needsCoachReview, true);
});

test("block adapter maps matched exercises and prescriptions without losing paired grouping", () => {
  const blockCatalog = [
    ...catalog,
    { id: "military", name: "Press militar" },
    { id: "lateral", name: "Vuelos laterales" },
    { id: "plank", name: "Plancha" },
    { id: "mobility", name: "Movilidad de cadera" },
  ];
  const source = [
    "Día 1",
    "Eec: Movilidad de cadera 2x10",
    "A. Banco plano con barra 4x8 con 40kg",
    "B. Press militar + vuelos laterales 3x12",
    "C. Plancha 3x45seg",
  ].join("\n");
  const ir = parseRoutineIntermediateRepresentation(source, blockCatalog);
  let nextId = 0;
  const output = toBlockRoutineOutput(ir, () => `generated-${++nextId}`);

  assert.equal(output.format, "blocks");
  assert.equal(output.issues.length, 0);
  assert.ok(output.plan);
  assert.equal(output.plan.version, 2);
  assert.equal(output.plan.days[0].name, "Día 1");
  assert.equal(output.plan.days[0].blocks.length, 4);
  assert.equal(output.plan.days[0].blocks[1].rounds, 4);
  assert.equal(output.plan.days[0].blocks[1].exercises[0].exercise_id, "bench");
  assert.equal(output.plan.days[0].blocks[1].exercises[0].reps, "8");
  assert.equal(output.plan.days[0].blocks[1].exercises[0].weight_kg, 40);
  assert.doesNotMatch(output.plan.days[0].blocks[1].exercises[0].note, /Banco plano con barra/);
  assert.equal(output.plan.days[0].blocks[2].exercises.length, 2);
  assert.equal(output.plan.days[0].blocks[3].exercises[0].mode, "time");
  assert.equal(output.plan.days[0].blocks[3].exercises[0].duration, 45);
  assert.equal(output.needsCoachReview, false);
});

test("block adapter refuses to emit a partial plan when an exercise is missing or ambiguous", () => {
  const ambiguousCatalog = [
    ...catalog,
    { id: "bench-alt", name: "Press horizontal", aliases: ["press banca barra"] },
  ];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nA. Press banca barra 3x8\nB. Ejercicio inventado 4x10",
    ambiguousCatalog,
  );
  const output = toBlockRoutineOutput(ir, () => "unused");

  assert.equal(output.plan, null);
  assert.deepEqual(output.issues.map(issue => issue.code), [
    "ambiguous-exercise",
    "missing-exercise",
  ]);
  assert.equal(output.issues.find(issue => issue.code === "missing-exercise")?.exerciseName, "Ejercicio inventado");
  assert.equal(output.needsCoachReview, true);
  assert.ok(output.preservedText.includes("Press banca barra 3x8"));
  assert.ok(output.preservedText.includes("Ejercicio inventado 4x10"));
});

test("block adapter retains progressions and unclassified text for coach review", () => {
  const source = [
    "Objetivo: fuerza",
    "Día 1",
    "A. Banco plano con barra",
    "SEMANA 1 l 4x4",
    "SEMANA 2 l 4x6",
    "Nota: Recordar técnica estricta",
  ].join("\n");
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const output = toBlockRoutineOutput(ir, () => "generated");

  assert.ok(output.plan);
  assert.equal(output.needsCoachReview, true);
  assert.ok(output.preservedText.includes("Objetivo: fuerza"));
  assert.ok(output.preservedText.includes("Nota: Recordar técnica estricta"));
  assert.ok(output.preservedText.some(text => text.includes("SEMANA 1 l 4x4")));
  assert.match(output.plan.days[0].blocks[0].exercises[0].note, /SEMANA 2 l 4x6/);
  assert.ok(output.issues.some(issue => issue.code === "unclassified-text"));
});

test("resolves an exact catalog exercise prefix while retaining trailing coach cues", () => {
  const source = "Día 1\nA. Banco plano con barra 4x8 controlando la bajada";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const exercise = ir.days[0].sections[0].entries[0].exercises[0];

  assert.equal(exercise.sourceName, "Banco plano con barra");
  assert.equal(exercise.resolution.status, "matched");
  assert.equal(exercise.resolution.status === "matched" ? exercise.resolution.exerciseId : null, "bench");
  assert.match(ir.days[0].sections[0].entries[0].prescription.instructions, /controlando la bajada/);
});

test("preserves punctuation in catalog exercise names when stripping trailing cues", () => {
  const hyphenatedCatalog = [{ id: "deadlift", name: "Peso muerto convencional" }];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\nA. Peso-muerto convencional 4x8 controlando la bajada",
    hyphenatedCatalog,
  );
  const exercise = ir.days[0].sections[0].entries[0].exercises[0];

  assert.equal(exercise.sourceName, "Peso-muerto convencional");
  assert.equal(exercise.resolution.status, "matched");
  assert.equal(exercise.resolution.status === "matched" ? exercise.resolution.exerciseId : null, "deadlift");
});

test("block adapter marks preserved instructions and unsupported prescription details for coach review", () => {
  const blockCatalog = [{ id: "bench", name: "Banco plano con barra" }];
  const source = "Día 1\nA. Banco plano con barra 4x8 controlando la bajada descanso 90seg cada 2min x brazo al fallo";
  const ir = parseRoutineIntermediateRepresentation(source, blockCatalog);
  const output = toBlockRoutineOutput(ir, () => "generated");
  const exercise = output.plan?.days[0]?.blocks[0]?.exercises[0];

  assert.ok(output.plan);
  assert.equal(output.needsCoachReview, true);
  assert.ok(output.issues.some(issue => issue.code === "preserved-in-note"));
  assert.match(exercise?.note ?? "", /controlando la bajada/);
  assert.match(exercise?.note ?? "", /Descanso: 90 seconds/);
  assert.match(exercise?.note ?? "", /Intervalo: cada 2 minutes/);
  assert.match(exercise?.note ?? "", /por brazo/);
  assert.match(exercise?.note ?? "", /Al fallo/);
  assert.ok(output.preservedText.some(text => text.includes("controlando la bajada")));
});

test("block adapter marks missing sets or reps/duration for coach review", () => {
  const ir = parseRoutineIntermediateRepresentation("Día 1\nA. Banco plano con barra", catalog);
  const output = toBlockRoutineOutput(ir, () => "generated");

  assert.ok(output.plan);
  assert.equal(output.needsCoachReview, true);
  assert.ok(output.issues.some(issue => issue.code === "incomplete-prescription"));
  assert.equal(output.plan.days[0].blocks[0].rounds, 1);
});

test("block adapter converts fractional minutes to exact integer seconds", () => {
  for (const [minutes, seconds] of [["1,5", 90], ["2.05", 123]]) {
    const ir = parseRoutineIntermediateRepresentation(`Día 1\nA. Plancha 3×${minutes}min`, [{ id: "plank", name: "Plancha" }]);
    const output = toBlockRoutineOutput(ir, () => "generated");
    const exercise = output.plan?.days[0]?.blocks[0]?.exercises[0];
    assert.equal(exercise?.duration, seconds);
    assert.equal(exercise?.unit, "seconds");
    assert.deepEqual(output.issues, []);
  }
});

test("block adapter blocks durations that cannot be stored without rounding", () => {
  for (const duration of ["0,5seg", "0,01min", "0seg", "86401seg"]) {
    const ir = parseRoutineIntermediateRepresentation(`Día 1\nA. Plancha 3x${duration}`, [{ id: "plank", name: "Plancha" }]);
    const output = toBlockRoutineOutput(ir, () => "generated");
    assert.equal(output.plan, null);
    assert.equal(output.needsCoachReview, true);
    assert.ok(output.issues.some(issue => issue.code === "incomplete-prescription"));
  }
});

test("block adapter refuses to apply a routine with no structured exercise entries", () => {
  const source = "Objetivo: mejorar movilidad\nRecordar hidratarse";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const output = toBlockRoutineOutput(ir, () => "unused");

  assert.equal(output.plan, null);
  assert.equal(output.needsCoachReview, true);
  assert.ok(output.issues.some(issue => issue.code === "empty-entry"));
  assert.ok(output.preservedText.includes("Objetivo: mejorar movilidad"));
  assert.ok(output.preservedText.includes("Recordar hidratarse"));
});


test("appends preserved observations with real line breaks and without duplicating existing lines", () => {
  assert.equal(
    appendPreservedRoutineNotes("Nota previa", ["Objetivo: fuerza", "Recordar hidratarse"]),
    "Nota previa\nObjetivo: fuerza\nRecordar hidratarse",
  );
  assert.equal(
    appendPreservedRoutineNotes("Nota previa\nObjetivo: fuerza", ["Objetivo: fuerza", "Recordar hidratarse"]),
    "Nota previa\nObjetivo: fuerza\nRecordar hidratarse",
  );
  assert.equal(
    appendPreservedRoutineNotes("Nota previa\r\n", ["Objetivo: fuerza", "Objetivo: fuerza"]),
    "Nota previa\r\nObjetivo: fuerza",
  );
  assert.equal(appendPreservedRoutineNotes("", ["", "  "]), "");
});


test("recognizes numbered and named blocks and spoken day labels", () => {
  const parsed = parseRoutineStructure([
    "Día uno",
    "1. Sentadilla con barra 4x8",
    "Bloque 2",
    "Press militar 3x10",
    "Día 2",
    "A. Banco plano con barra 4x8",
  ].join("\\n"));

  assert.equal(parsed.days.length, 2);
  assert.equal(parsed.days[0].label, "Día uno");
  assert.equal(parsed.days[0].sections[0].label, "1");
  assert.equal(parsed.days[0].sections[0].entries[0].raw, "Sentadilla con barra 4x8");
  assert.equal(parsed.days[0].sections[1].label, "Bloque 2");
  assert.equal(parsed.days[0].sections[1].entries[0].raw, "Press militar 3x10");
});

test("splits catalog exercises joined by spoken y and keeps each prescription independent", () => {
  const pairCatalog = [
    { id: "squat", name: "Sentadillas con barra" },
    { id: "bulgarian", name: "Estocadas búlgaras" },
  ];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\\nA. Sentadillas con barra 4x4 y estocadas búlgaras 4x10",
    pairCatalog,
  );
  const entry = ir.days[0].sections[0].entries[0];

  assert.equal(entry.exercises.length, 2);
  assert.deepEqual(entry.exercises.map(exercise => ({
    name: exercise.sourceName,
    sets: exercise.prescription.sets,
    reps: exercise.prescription.reps,
    id: exercise.resolution.status === "matched" ? exercise.resolution.exerciseId : null,
  })), [
    { name: "Sentadillas con barra", sets: 4, reps: 4, id: "squat" },
    { name: "Estocadas búlgaras", sets: 4, reps: 10, id: "bulgarian" },
  ]);
});

test("preserves known exercise recognition when a second spoken exercise is missing", () => {
  const pairCatalog = [{ id: "squat", name: "Sentadillas con barra" }];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\\nA. Sentadillas con barra 4x4 y ejercicio nuevo 3x10",
    pairCatalog,
  );
  const exercises = ir.days[0].sections[0].entries[0].exercises;

  assert.equal(exercises.length, 2);
  assert.equal(exercises[0].resolution.status, "matched");
  assert.equal(exercises[1].resolution.status, "missing");
  assert.equal(exercises[1].prescription.sets, 3);
  assert.equal(exercises[1].prescription.reps, 10);
});

test("block adapter keeps different rep prescriptions in the same section block when rounds match", () => {
  const pairCatalog = [
    { id: "squat", name: "Sentadillas con barra" },
    { id: "bulgarian", name: "Estocadas búlgaras" },
  ];
  const ir = parseRoutineIntermediateRepresentation(
    "Día 1\\nA. Sentadillas con barra 4x4 y estocadas búlgaras 4x10",
    pairCatalog,
  );
  let nextId = 0;
  const output = toBlockRoutineOutput(ir, () => `id-${++nextId}`);
  const block = output.plan?.days[0]?.blocks[0];

  assert.ok(output.plan);
  assert.equal(output.issues.length, 0);
  assert.equal(block?.name, "A.");
  assert.equal(block?.rounds, 4);
  assert.deepEqual(block?.exercises.map(exercise => exercise.reps), ["4", "10"]);
  assert.deepEqual(block?.exercises.map(exercise => exercise.exercise_id), ["squat", "bulgarian"]);
});


test("normalizes inline dictated day and block headings into separate lines", () => {
  const source = "Día 1 A. Banco plano con barra 4x8 Día 2 B. Sentadilla con barra 4x4";
  const normalized = normalizeRoutineTextLayout(source);
  assert.equal(normalized, [
    "Día 1",
    "A. Banco plano con barra 4x8",
    "Día 2",
    "B. Sentadilla con barra 4x4",
  ].join("\\n"));

  const parsed = parseRoutineStructure(source);
  assert.equal(parsed.days.length, 2);
  assert.equal(parsed.days[0].sections[0].entries[0].raw, "Banco plano con barra 4x8");
  assert.equal(parsed.days[1].sections[0].entries[0].raw, "Sentadilla con barra 4x4");
});

test("free-text adapter inserts structural line breaks without collapsing existing blank lines", () => {
  const source = "Objetivo: fuerza\\n\\nDía 1 A. Banco plano con barra 4x8 Día 2 B. Sentadilla con barra 4x4";
  const ir = parseRoutineIntermediateRepresentation(source, catalog);
  const output = toFreeTextRoutineOutput(ir);
  assert.equal(output.text, [
    "Objetivo: fuerza",
    "",
    "Día 1",
    "A. Banco plano con barra 4x8",
    "Día 2",
    "B. Sentadilla con barra 4x4",
  ].join("\\n"));
});


test("adds the standard trailing dot to spoken block markers without punctuation", () => {
  assert.equal(
    normalizeRoutineTextLayout("Día 1 A Sentadillas con barra 4x4 Bloque 1 Press militar 3x10"),
    "Día 1\\nA. Sentadillas con barra 4x4\\nBloque 1. Press militar 3x10",
  );
});
