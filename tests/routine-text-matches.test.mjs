import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRoutineTextMentions,
  findRoutineTextMatches,
} from "../src/lib/routines/routine-text-matches.ts";

test("finds catalog exercise names in unstructured text and preserves Unicode offsets", () => {
  const source = "🏋️ Hoy toca BANCO-plano con barra 4x8 y plancha 3x30s.";
  const matches = findRoutineTextMatches(source, [
    { id: "bench", name: "Banco plano con barra" },
    { id: "plank", name: "Plancha" },
  ]);

  assert.deepEqual(matches.map(item => ({
    sourceName: item.sourceName,
    start: item.start,
    end: item.end,
    exerciseId: item.resolution.status === "matched" ? item.resolution.exerciseId : null,
  })), [
    {
      sourceName: "BANCO-plano con barra",
      start: 12,
      end: 33,
      exerciseId: "bench",
    },
    {
      sourceName: "plancha",
      start: 40,
      end: 47,
      exerciseId: "plank",
    },
  ]);
});

test("requires whole phrase boundaries instead of matching inside other words", () => {
  const matches = findRoutineTextMatches("prebancoplanoX, banco plano.", [
    { id: "bench", name: "Banco plano" },
  ]);

  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.sourceName, "banco plano");
});

test("prefers the longest exact catalog phrase when names overlap", () => {
  const matches = findRoutineTextMatches("Press banca 4x8", [
    { id: "press", name: "Press" },
    { id: "bench", name: "Press banca" },
  ]);

  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.sourceName, "Press banca");
  assert.equal(matches[0]?.resolution.status, "matched");
  assert.equal(matches[0]?.resolution.status === "matched" ? matches[0].resolution.exerciseId : null, "bench");
});

test("keeps duplicate normalized catalog names ambiguous", () => {
  const matches = findRoutineTextMatches("Press-militar 3x10", [
    { id: "a", name: "Press militar" },
    { id: "b", name: "Press-militar" },
  ]);

  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.resolution.status, "ambiguous");
  assert.deepEqual(matches[0]?.resolution.candidateIds, ["a", "b"]);
});

test("does not match text inside excluded structured-entry ranges", () => {
  const source = "Día 1\nA. Press banca 3x8";
  const start = Array.from(source.slice(0, source.indexOf("Press banca"))).length;
  const end = start + Array.from("Press banca").length;
  const matches = findRoutineTextMatches(source, [
    { id: "press", name: "Press" },
    { id: "bench", name: "Press banca" },
  ], [{ start, end }]);

  assert.deepEqual(matches, []);
});

test("adds only non-overlapping mentions and preserves existing ones", () => {
  const source = "Press banca y plancha";
  const matches = findRoutineTextMatches(source, [
    { id: "bench", name: "Press banca" },
    { id: "plank", name: "Plancha" },
  ]);
  const existing = [{ exercise_id: "legacy", start: 0, end: 11, text: "Press banca" }];
  const mentions = buildRoutineTextMentions(matches, existing);

  assert.deepEqual(mentions, [
    { exercise_id: "legacy", start: 0, end: 11, text: "Press banca" },
    { exercise_id: "plank", start: 14, end: 21, text: "plancha" },
  ]);
});
