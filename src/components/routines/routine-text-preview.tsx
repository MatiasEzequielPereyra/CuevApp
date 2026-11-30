"use client";

import type { ReactNode } from "react";
import { ExerciseMention } from "@/components/routines/exercise-mention";
import { StudentWorkoutExerciseSummary } from "@/components/routines/student-workout-exercise-summary";
import type { RoutineMention } from "@/lib/routines/mentions";

export function RoutineTextPreview({ value, mentions, studentId, exerciseTrackingModes = [] }: {
  value: string;
  mentions: RoutineMention[];
  studentId?: string;
  exerciseTrackingModes?: { id: string; tracking_mode: "weight" | "time" }[];
}) {
  // Mention offsets are Unicode code points, not UTF-16 code units.
  const points = Array.from(value);
  const trackingModes = new Map(exerciseTrackingModes.map(exercise => [exercise.id, exercise.tracking_mode]));
  const ordered = [...mentions].sort((a,b)=>a.start-b.start);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [index, mention] of ordered.entries()) {
    if (mention.start < cursor || mention.start < 0 || mention.end > points.length
      || points.slice(mention.start, mention.end).join("") !== mention.text) continue;
    if (mention.start > cursor) parts.push(points.slice(cursor,mention.start).join(""));
    parts.push(
      <span className="routine-text-preview-mention" key={`${mention.exercise_id}-${mention.start}-${index}`}>
        <ExerciseMention exerciseId={mention.exercise_id} name={mention.text} description={null}
          videoAvailability="unknown" text={mention.text} publicationId="" trackingMode={trackingModes.get(mention.exercise_id) ?? "weight"}
          {...(studentId ? { studentId } : {})} showWorkoutLogger={Boolean(studentId)} />
        {studentId && <StudentWorkoutExerciseSummary exerciseId={mention.exercise_id} exerciseName={mention.text} studentId={studentId} />}
      </span>
    );
    cursor=mention.end;
  }
  if(cursor<points.length) parts.push(points.slice(cursor).join(""));
  return <div className="routine-text-preview" style={{ whiteSpace: "pre-wrap" }}>{parts}</div>;
}
