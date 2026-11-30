"use client";

import { useEffect, useState } from "react";

type AuditState = {
  entry?: { entry_mode?: "quick" | "sets"; tracking_mode?: "weight" | "time"; quick_weight_kg?: number | null; quick_duration_seconds?: number | null };
  sets?: { reps?: number | null; weight_kg?: number | null; duration_seconds?: number | null }[];
};
type AuditItem = {
  id: string;
  action: "update";
  before_state: AuditState;
  after_state: AuditState;
  created_at: string;
  actor_email: string | null;
};

function describe(state: AuditState) {
  const entry = state.entry;
  if (!entry) return "Registro";
  if (entry.entry_mode === "quick") {
    return entry.tracking_mode === "weight"
      ? `${entry.quick_weight_kg ?? "—"} kg`
      : `${entry.quick_duration_seconds ?? "—"} s`;
  }
  return (state.sets ?? []).map((set, index) => entry.tracking_mode === "weight"
    ? `${index + 1}: ${set.reps ?? "—"} rep. × ${set.weight_kg ?? "—"} kg`
    : `${index + 1}: ${set.duration_seconds ?? "—"} s`).join(" · ") || "Sin series";
}

export function StudentWorkoutAudit({ studentId, exerciseId }: { studentId: string; exerciseId: string }) {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let latestRequest = 0;
    const controllers = new Set<AbortController>();
    const params = new URLSearchParams({ audit: "1", student_id: studentId, exercise_id: exerciseId, limit: "20" });
    const load = () => {
      const controller = new AbortController();
      controllers.add(controller);
      const request = ++latestRequest;
      void fetch("/api/entrenamientos?" + params.toString(), { cache: "no-store", signal: controller.signal })
        .then(async response => {
          const data = await response.json();
          if (!response.ok) throw new Error(data.message || "No pudimos cargar la auditoría.");
          if (active && request === latestRequest) {
            setItems(Array.isArray(data.audit) ? data.audit : []);
            setError("");
          }
        })
        .catch(cause => {
          if (active && request === latestRequest && !controller.signal.aborted) {
            setError(cause instanceof Error ? cause.message : "No pudimos cargar la auditoría.");
          }
        })
        .finally(() => {
          controllers.delete(controller);
          if (active && request === latestRequest) setLoading(false);
        });
    };
    const onUpdated = (event: Event) => {
      if ((event as CustomEvent<{ exerciseId?: string }>).detail?.exerciseId === exerciseId) load();
    };
    load();
    window.addEventListener("cueva-workout-updated", onUpdated);
    return () => {
      active = false;
      latestRequest++;
      controllers.forEach(controller => controller.abort());
      window.removeEventListener("cueva-workout-updated", onUpdated);
    };
  }, [studentId, exerciseId]);

  return <section className="student-workout-audit" aria-label="Auditoría de cambios administrativos">
    <h4>Auditoría de cambios</h4>
    {loading ? <p role="status">Consultando cambios…</p>
      : error ? <p role="alert">{error}</p>
      : !items.length ? <p>No hay modificaciones administrativas registradas.</p>
      : <ol>{items.map(item => <li key={item.id}>
        <div><strong>{item.actor_email || "Administrador"}</strong>
          <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })}</time>
        </div>
        <p><span>Antes: {describe(item.before_state)}</span><span aria-hidden="true"> → </span><strong>Después: {describe(item.after_state)}</strong></p>
      </li>)}</ol>}
  </section>;
}
