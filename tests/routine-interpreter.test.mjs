import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeExerciseName,
  parseRoutinePrescription,
  parseRoutineStructure,
  resolveExerciseReference,
} from "../src/lib/routines/interpreter.ts";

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
