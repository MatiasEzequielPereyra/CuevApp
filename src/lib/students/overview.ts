import type { studentAdmin } from "./server";
import { readRenewal, type RenewalSnapshot } from "../payments/membership.ts";
import { readRoutineStates } from "../routines/active.ts";

type Client = NonNullable<Awaited<ReturnType<typeof studentAdmin>>>;
export type QuotaState = "paid" | "pending" | "overdue" | "missing" | "unknown" | "inactive" | "review";
export type RoutineState = "published" | "draft" | "missing" | "unknown";
export type AccessState = "registered" | "invited" | "pending" | "review" | "missing" | "unknown";
export type StudentOverview = {
  quota: QuotaState; routine: RoutineState; access: AccessState;
  balance: string | null; dueOn: string | null;
};
export const unavailableOverview: StudentOverview = {
  quota: "unknown", routine: "unknown", access: "unknown", balance: null, dueOn: null,
};
export const quotaLabels: Record<QuotaState, string> = {
  paid: "Al día", pending: "Pendiente", overdue: "Vencida", missing: "Sin período", unknown: "No disponible",
  inactive: "Inactiva", review: "Requiere conciliación",
};
export const routineLabels: Record<RoutineState, string> = {
  published: "Publicada", draft: "Borrador", missing: "Sin rutina", unknown: "No disponible",
};
export const accessLabels: Record<AccessState, string> = {
  registered: "Registro confirmado", invited: "Invitación enviada", pending: "Pendiente", review: "Revisar acceso", missing: "Sin solicitud", unknown: "No disponible",
};
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function relation(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null || (Array.isArray(value) && value.length === 0)) return null;
  if (Array.isArray(value)) return record(value[0]) ?? undefined;
  return record(value) ?? undefined;
}
function cents(value: unknown): bigint {
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw Error("Invalid monetary value");
}
export function readRoutine(value: unknown): RoutineState {
  const row = record(value);
  if (!row) return "unknown";
  const publication = relation(row.cueva_routine_publications);
  const draft = relation(row.cueva_routine_drafts);
  if (publication) return "published";
  if (publication === undefined || draft === undefined) return "unknown";
  return draft ? "draft" : "missing";
}
export function readAccess(value: unknown): AccessState {
  const row = record(value);
  if (!row) return "unknown";
  const invite = relation(row.cueva_student_invitations);
  if (invite === undefined) return "unknown";
  if (!invite) return "missing";
  if (invite.state === "self_registered") return invite.user_id ? "registered" : "review";
  if (invite.state === "sent") return invite.user_id ? "invited" : "review";
  if (invite.state === "blocked" || invite.state === "failed") return "pending";
  if (invite.state === "review" || invite.state === "processing") return "review";
  return "unknown";
}
export function readQuota(snapshot: unknown, today: string): Pick<StudentOverview, "quota" | "balance" | "dueOn"> {
  const unknown = { quota: "unknown" as const, balance: null, dueOn: null };
  const data = record(snapshot);
  if (!data || !Array.isArray(data.periods)) return unknown;
  const current = data.periods.map(record).find(period => period?.month === today.slice(0, 7) + "-01");
  if (!current) return data.periods.some(period => !record(period) || typeof record(period)?.month !== "string") ? unknown : { quota: "missing", balance: null, dueOn: null };
  try {
    const balance = cents(current.cents) - cents(current.paid);
    if (balance < 0n || typeof current.due_on !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(current.due_on)) return unknown;
    return { quota: balance === 0n ? "paid" : current.due_on < today ? "overdue" : "pending", balance: balance.toString(), dueOn: current.due_on };
  } catch { return unknown; }
}

export function readRenewalQuota(snapshot: RenewalSnapshot): Pick<StudentOverview, "quota" | "balance" | "dueOn"> {
  const coverage = { balance: snapshot.balance ?? null, dueOn: snapshot.expires_on ?? snapshot.first_due_on ?? null };
  if (!snapshot.active) return { ...coverage, quota: "inactive" };
  if (snapshot.state === "review_required") return { ...coverage, quota: "review" };
  if (snapshot.days_remaining != null) return { ...coverage, quota: snapshot.days_remaining < 0 ? "overdue" : "paid" };
  if (snapshot.first_due_on) {
    return { ...coverage, quota: snapshot.first_due_on < snapshot.today ? "overdue" : "pending" };
  }
  return { ...coverage, quota: snapshot.period_id ? "pending" : "missing" };
}

// Reuse the existing canonical financial RPC, including reversal and partial-payment
// semantics. Bounded parallelism prevents one large fanout; never call it with null.
export async function loadStudentOverviews(client: Client, ids: string[], today: string) {
  const result = new Map<string, StudentOverview>();
  for (const id of ids) result.set(id, { ...unavailableOverview });
  for (let offset = 0; offset < ids.length; offset += 50) {
    const chunk = ids.slice(offset, offset + 50);
    try {
    const [summary, routines] = await Promise.all([
      client.from("cueva_students").select("id,cueva_student_invitations(state,user_id)").in("id", chunk),
      readRoutineStates(client, chunk),
    ]);
    if (!routines.error) {
      for (const routine of routines.data) {
        const state = result.get(routine.student_id);
        if (state) state.routine = routine.publication_id ? "published"
          : routine.draft_revision > routine.retired_revision ? "draft" : "missing";
      }
    }
    if (!summary.error) {
      for (const value of summary.data ?? []) {
        const row = record(value);
        const state = typeof row?.id === "string" ? result.get(row.id) : undefined;
        if (state) state.access = readAccess(value);
      }
    }
    } catch { /* A failed relation read leaves routine and access unknown. */ }
    for (let start = 0; start < chunk.length; start += 8) {
      await Promise.all(chunk.slice(start, start + 8).map(async id => {
        try {
          const state = result.get(id);
          const renewal = await readRenewal(client, id);
          if (!state || renewal.unavailable) return;
          if (renewal.snapshot) {
            Object.assign(state, readRenewalQuota(renewal.snapshot));
          } else {
            const response = await client.rpc("cueva_billing_snapshot", { student: id });
            if (!response.error) Object.assign(state, readQuota(response.data, today));
          }
        } catch { /* A failed read leaves the quota unknown. */ }
      }));
    }
  }
  return result;
}
