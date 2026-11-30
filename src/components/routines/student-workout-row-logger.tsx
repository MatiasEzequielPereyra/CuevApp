"use client";

import { useState } from "react";
import { StudentWorkoutLogger } from "@/components/routines/student-workout-logger";

type RowExercise = {
  id: string;
  name: string;
  tracking_mode: "weight" | "time";
  targetId?: string;
};

export function StudentWorkoutRowLogger({ exercises, publicationId, embedded = false, studentId }: {
  exercises: RowExercise[];
  publicationId: string;
  embedded?: boolean;
  studentId?: string;
}) {
  const unique = exercises.filter((exercise, index) =>
    exercises.findIndex(item => item.id === exercise.id) === index
  );
  // A row can contain several exercises. Never infer the logging target from
  // the mention that opened the panel: require an explicit user selection.
  const [selectedId, setSelectedId] = useState("");
  const selected = unique.find(item => item.id === selectedId);

  if (!unique.length) return null;

  return (
    <div className="student-workout-row">
      <label className="student-workout-row-select">
        Ejercicio
        <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
          <option value="">Elegí un ejercicio…</option>
          {unique.map(exercise => <option key={exercise.id} value={exercise.id}>{exercise.name}</option>)}
        </select>
      </label>
      {selected && (
        <StudentWorkoutLogger key={selected.id} publicationId={publicationId} exerciseId={selected.id}
          exerciseName={selected.name} trackingMode={selected.tracking_mode}
          {...(selected.targetId ? { targetId: selected.targetId } : {})}
          embedded={embedded} {...(studentId ? { studentId } : {})} />
      )}
    </div>
  );
}
