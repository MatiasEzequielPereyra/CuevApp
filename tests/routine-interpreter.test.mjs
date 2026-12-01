import test from "node:test";
import assert from "node:assert/strict";
import { normalizeExerciseName, resolveExerciseReference } from "../src/lib/routines/interpreter.ts";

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
