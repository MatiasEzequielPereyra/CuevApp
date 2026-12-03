import { notFound, redirect } from "next/navigation";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { completeSelfRegistration } from "@/lib/product-auth/self-registration";
import { AdminDashboard, type AdminHomeSummary } from "@/components/dashboard/admin-dashboard";
import type { Snapshot } from "@/lib/payments/money";
import { readRenewal, renewalInterfaceEnabled } from "@/lib/payments/membership";
import { BrandMark } from "@/components/brand/brand-mark";
import { ThemePicker } from "@/components/theme/theme-picker";
import { StudentShell } from "@/components/routines/student-shell";
import { StudentHome } from "@/components/routines/student-home";
import { PushNotificationSettings } from "@/components/notifications/push-notification-settings";

export const dynamic = "force-dynamic";

type StudentMembershipSummary = {
  active: boolean;
  current: { due_on: string | null; balance: string | null; status: "paid" | "overdue" | "pending" } | null;
};

async function adminHomeSummary(auth: Awaited<ReturnType<typeof userClient>>): Promise<AdminHomeSummary> {
  // Read-only authenticated admin queries; incomplete result sets cannot produce misleading totals.
  const [students, receipts, publications, billing, coverage] = await Promise.allSettled([
    auth.from("cueva_students").select("id", { count: "exact" }).eq("active", true).limit(1000),
    auth.from("cueva_payment_receipts").select("id", { count: "exact", head: true }).eq("state", "pending"),
    auth.from("cueva_active_routine_publications").select("student_id", { count: "exact" }).limit(1000),
    auth.rpc("cueva_billing_snapshot", { student: null }),
    renewalInterfaceEnabled() ? auth.rpc("cueva_membership_overview") : Promise.resolve(null),
  ]);
  const active = students.status === "fulfilled" && !students.value.error ? students.value : null;
  const pending = receipts.status === "fulfilled" && !receipts.value.error ? receipts.value.count : null;
  const routineRows = publications.status === "fulfilled" && !publications.value.error ? publications.value : null;
  let withoutRoutine: number | null = null;
  if (active?.data && routineRows?.data && active.count === active.data.length && routineRows.count === routineRows.data.length) {
    const assigned = new Set(routineRows.data.map(row => row.student_id));
    withoutRoutine = active.data.filter(row => !assigned.has(row.id)).length;
  }
  let pendingPeriods: number | null = null;
  if (billing.status === "fulfilled" && !billing.value.error) {
    const snapshot = billing.value.data as Snapshot | null;
    if (snapshot && Array.isArray(snapshot.periods)) {
      try {
        pendingPeriods = snapshot.periods.filter(period => BigInt(period.cents) > BigInt(period.paid)).length;
      } catch { /* Unreadable balances are never represented as zero. */ }
    }
  }
  return {
    activeStudents: active?.count ?? null,
    pendingPeriods,
    pendingReceipts: pending,
    withoutRoutine,
    renewal: coverage.status === "fulfilled" && !coverage.value?.error ? coverage.value?.data ?? null : null,
  };
}

export default async function AccountPage() {
  const cfg = productConfig();
  if (!cfg) notFound();
  const auth = await userClient(true);
  const { data: { user }, error } = await auth.auth.getUser();
  if (error || !user) redirect("/ingresar");
  let profile = await auth.from("cueva_profiles").select("role").maybeSingle();
  // A new user may have confirmed the email on another device, without
  // completing the one-time callback. Complete only their own new enrollment.
  if (!profile.error && !profile.data && cfg.selfRegistrationEnabled && user.email_confirmed_at) {
    const enrollment = await completeSelfRegistration(auth, user.id);
    if (enrollment === "needs_review" || enrollment === "invalid" || enrollment === "error") {
      return <main className="shell"><h1>Tu registro está pendiente</h1>
        <p>Tu correo está confirmado. Si ya existe una ficha con ese correo, el gimnasio debe verificar la vinculación. No hace falta solicitar otra invitación.</p>
        <a href="/ingresar">Volver al ingreso</a>
      </main>;
    }
    if (enrollment === "created") {
      profile = await auth.from("cueva_profiles").select("role").maybeSingle();
    }
  }
  if (profile.error || !profile.data) return <main><h1>Acceso no disponible</h1></main>;
  if (profile.data.role !== "admin" && profile.data.role !== "alumno") return <main><h1>Acceso restringido</h1></main>;
  if (profile.data.role === "alumno") {
    const [{ data: membership, error: membershipError }, inboxCount, renewal] = await Promise.all([
      auth.rpc("cueva_membership_snapshot"),
      auth.from("cueva_notification_inbox").select("id", { count: "exact", head: true }).is("read_at", null),
      readRenewal(auth, null),
    ]);
    const cycle = renewal.snapshot;
    let summary = membershipError ? null : membership as StudentMembershipSummary | null;
    if (renewal.unavailable) summary = null;
    if (cycle && cycle.state !== "review_required") {
      summary = {
        active: cycle.active,
        current: cycle.expires_on || cycle.period_id ? {
          due_on: cycle.expires_on ?? null,
          balance: cycle.balance ?? null,
          status: cycle.days_remaining == null ? "pending" : cycle.days_remaining < 0 ? "overdue" : "paid",
        } : null,
      };
    }
    const name = user.user_metadata?.full_name;
    return <StudentShell active="cuenta">
      <PushNotificationSettings onboarding />
      <StudentHome name={typeof name === "string" ? name.trim().split(/\s+/)[0] : undefined}
        membership={summary}
        unread={inboxCount.error ? null : inboxCount.count ?? 0} />
    </StudentShell>;
  }
  const fullName = user.user_metadata?.full_name;
  const email = user.email ?? "Cuenta de CUEVA";
  const displayName = typeof fullName === "string" && fullName.trim() ? fullName.trim() : email;
  const summary = await adminHomeSummary(auth);
  return <AdminDashboard displayName={displayName} email={email} role="Administrador" logo={<BrandMark size={42} />} themePicker={<ThemePicker />} summary={summary} />;
}
