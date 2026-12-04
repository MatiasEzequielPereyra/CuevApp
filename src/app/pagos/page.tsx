import Link from "next/link";
import { AdminShell } from "@/components/dashboard/admin-dashboard";
import { BrandMark } from "@/components/brand/brand-mark";
import { BillingForm } from "@/components/payments/billing-form";
import { DueDateManager } from "@/components/payments/due-date-manager";
import { ThemePicker } from "@/components/theme/theme-picker";
import { pesos, type Period, type Snapshot } from "@/lib/payments/money";
import { formatCivilDate } from "@/lib/payments/civil-date";
import { readRenewal, readTransition, renewalInterfaceEnabled, type TransitionPreview, type UpcomingDue } from "@/lib/payments/membership";
import { buenosAiresDate } from "@/lib/students/date";
import { studentSearchFilter } from "@/lib/students/search";
import { studentAdmin } from "@/lib/students/server";

export const dynamic = "force-dynamic";

const movementTimeFormatter = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit", month: "2-digit", year: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  timeZone: "America/Argentina/Buenos_Aires",
});

const transitionReasons: Record<Exclude<TransitionPreview["state"], "adoptable">, string> = {
  no_period: "Esta ficha todavía no tiene períodos anteriores.",
  inactive: "La ficha está inactiva.",
  enrolled: "Hay ciclos que requieren revisión del historial.",
  pending_receipt: "Hay un comprobante pendiente de revisión.",
  reversed: "El historial contiene un pago anulado.",
  multiple_periods: "El historial contiene más de un período anterior.",
  adjusted_due: "El vencimiento anterior se modificó o no coincide con el calendario registrado.",
  unpaid: "La cuota histórica no tiene pagos confirmados.",
  unsettled_balance: "Los pagos confirmados no cubren exactamente el importe histórico.",
  ambiguous_date: "La fecha efectiva requiere revisión.",
};

function PeriodCard({ period, studentId, actorId, today, month, renewal }: {
  period: Period;
  studentId: string;
  actorId: string;
  today: string;
  month: string;
  renewal: boolean;
}) {
  const balance = BigInt(period.cents) - BigInt(period.paid);
  const overdue = balance > 0n && period.due_on < today;
  const headingId = `billing-period-${period.id}`;

  return (
    <article className="billing-panel billing-period-card" aria-labelledby={headingId}>
      <div className="billing-row">
        <h3 id={headingId}>{renewal ? `Cuota del ${formatCivilDate(period.due_on)}` : `Período ${period.month.slice(0, 7)}`}</h3>
        <span className="billing-status" data-state={balance <= 0n ? "paid" : overdue ? "overdue" : "pending"}>
          {balance <= 0n ? "Pagado" : overdue ? "Vencido" : "Pendiente"}
        </span>
      </div>

      <dl className="billing-period-facts">
        <div className="billing-period-balance">
          <dt>Saldo pendiente</dt>
          <dd>{pesos(balance.toString())}</dd>
        </div>
        <div className="billing-period-due">
          <dt>Vencimiento</dt>
          <dd><time dateTime={period.due_on}>{formatCivilDate(period.due_on)}</time></dd>
        </div>
        <div><dt>Total</dt><dd>{pesos(period.cents)}</dd></div>
        <div><dt>Pagado</dt><dd>{pesos(period.paid)}</dd></div>
      </dl>

      {balance > 0n && (
        <details className="billing-payment">
          <summary className="billing-action billing-primary">Registrar pago</summary>
          <BillingForm kind="payment" studentId={studentId} periodId={period.id} month={month} today={today} actorId={actorId} />
        </details>
      )}

      {period.payments.length ? (
        <details className="billing-period-history">
          <summary className="billing-text-action">Historial de movimientos ({period.payments.length})</summary>
          <ul className="billing-movements">
            {period.payments.map(payment => (
              <li key={payment.id}>
                <strong>{pesos(payment.cents)} · {payment.reversal ? "Anulado" : "Confirmado"}</strong>
                <p>{formatCivilDate(payment.paid_on)} · {payment.method}</p>
                <p>Confirmó: {payment.actor}</p>
                <p>Registrado: {movementTimeFormatter.format(new Date(payment.recorded_at))}</p>
                {payment.reversal ? (
                  <>
                    <p>Motivo: {payment.reversal.reason}</p>
                    <p>Anuló: {payment.reversal.actor} · {movementTimeFormatter.format(new Date(payment.reversal.recorded_at))}</p>
                  </>
                ) : (
                  <details>
                    <summary className="billing-text-action">Corregir mediante anulación</summary>
                    <BillingForm kind="reverse" studentId={studentId} paymentId={payment.id} month={month} today={today} actorId={actorId} />
                  </details>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : <p className="billing-period-history">No hay pagos registrados.</p>}
    </article>
  );
}

export default async function Payments({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const client = await studentAdmin();
  if (!client) return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Volver a mi cuenta</Link></main>;
  const { data: { user } } = await client.auth.getUser();
  if (!user) return null;

  const params = await searchParams;
  const student = typeof params.alumno === "string" && /^[0-9a-f-]{36}$/i.test(params.alumno) ? params.alumno : null;
  const dueDatesView = params.vista === "vencimientos";
  const upcomingView = dueDatesView && params.filtro === "proximos";
  const viewHref = dueDatesView ? `/pagos?vista=vencimientos${upcomingView ? "&filtro=proximos" : ""}` : "/pagos";
  const studentHref = (id: string) => dueDatesView ? `${viewHref}&alumno=${id}` : `/pagos?alumno=${id}`;
  const q = typeof params.q === "string" ? params.q.slice(0, 100) : "";
  const shell = {
    displayName: user.email ?? "Cuenta CUEVA",
    email: user.email ?? "",
    role: "Administrador",
    logo: <BrandMark size={42} />,
    themePicker: <ThemePicker />,
    active: dueDatesView ? "vencimientos" as const : "pagos" as const,
  };

  if (upcomingView && !student) {
    const result = renewalInterfaceEnabled() ? await client.rpc("cueva_membership_upcoming_dues") : null;
    const upcoming = result?.error ? null : result?.data as UpcomingDue[] | null | undefined;
    return <AdminShell {...shell}>
      <div className="billing-page">
        <header className="billing-row billing-header">
          <div><h1>Vencimientos</h1><p>Desde hoy hasta dentro de tres días, inclusive.</p></div>
          <Link className="billing-action" href="/pagos?vista=vencimientos">Ver todos los alumnos</Link>
        </header>
        <section className="billing-panel" aria-labelledby="upcoming-dues">
          <h2 id="upcoming-dues">Próximos a vencer</h2>
          {!upcoming ? <p>Los próximos vencimientos no están disponibles.</p>
            : upcoming.length === 0 ? <p>No hay vencimientos en estos cuatro días.</p>
              : <ul className="billing-results">{upcoming.map(item => (
                <li key={item.id}>
                  <Link href={studentHref(item.id)}>
                    <strong>{item.last_name}, {item.first_name}</strong>
                    <small>{item.kind === "first_due" ? "Primera cuota" : "Membresía"}</small>
                    <time dateTime={item.due_on}>{formatCivilDate(item.due_on)}</time>
                  </Link>
                </li>
              ))}</ul>}
        </section>
      </div>
    </AdminShell>;
  }

  let query = client.from("cueva_students").select("id,first_name,last_name,active").order("last_name").limit(101);
  if (q) query = query.or(studentSearchFilter(q));
  if (student) query = query.eq("id", student);

  const students = await query;
  const selectedStudent = student ? students.data?.[0] : undefined;
  const [snapshot, renewal] = await Promise.all([
    client.rpc("cueva_billing_snapshot", { student }),
    student ? readRenewal(client, student) : Promise.resolve({ snapshot: null, unavailable: false }),
  ]);
  const cycle = renewal.snapshot;
  const firstDueRevision = cycle?.first_due_revision;
  const canSetFirstDue = cycle?.enabled && cycle.active && typeof firstDueRevision === "number"
    && (cycle.state === "open" ? !cycle.expected_previous && cycle.balance === cycle.price
      : (cycle.state === "offered" || cycle.state === "price_missing") && !cycle.expected_previous);
  const editableFirstDue = cycle?.first_due_on ?? (cycle?.state === "open" ? cycle.due_on : undefined);
  const transition = student && cycle?.state === "review_required" ? await readTransition(client, student) : null;
  const data = snapshot.data as Snapshot | null;
  const today = buenosAiresDate();
  const month = today.slice(0, 7);
  const [year, monthNumber] = month.split("-");
  const nextMonth = new Date(Date.UTC(Number(year), Number(monthNumber), 1)).toISOString().slice(0, 7);
  const [currentScheduleResult, nextScheduleResult, auditResult, attemptResult] = student ? await Promise.all([
    client.from("cueva_due_schedules")
      .select("id,due_day,effective_month,recorded_at")
      .eq("student_id", student)
      .lte("effective_month", month + "-01")
      .order("effective_month", { ascending: false })
      .order("recorded_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1),
    client.from("cueva_due_schedules")
      .select("id,due_day,effective_month,recorded_at")
      .eq("student_id", student)
      .lte("effective_month", nextMonth + "-01")
      .order("effective_month", { ascending: false })
      .order("recorded_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1),
    client.from("cueva_due_date_audit")
      .select("id,actor,actor_email,old_due_day,new_due_day,effective_month,scope,reason,result,recorded_at")
      .eq("student_id", student)
      .order("recorded_at", { ascending: false })
      .limit(50),
    client.from("cueva_due_date_attempts")
      .select("id,operation_id,actor_email,requested_due_day,effective_month,scope,requested_reason,error_code,error_message,recorded_at")
      .eq("student_id", student)
      .order("recorded_at", { ascending: false })
      .limit(50)
  ]) : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  const currentSchedule = currentScheduleResult.data?.[0];
  const nextSchedule = nextScheduleResult.data?.[0];
  const dueHistory = auditResult.data ?? [];

  return (
    <AdminShell {...shell}>
      <div className="billing-page">
        <header className="billing-row billing-header">
          <div>
            <h1>{dueDatesView ? "Vencimientos" : "Pagos y cuotas"}</h1>
            {dueDatesView && <p>Consultá y ajustá el día de vencimiento por alumno.</p>}
          </div>
          <nav className="billing-actions billing-header-actions" aria-label="Gestión de cuotas">
            {dueDatesView ? <Link className="billing-action" href="/pagos">Volver a Pagos y cuotas</Link> : (
              <>
                <Link className="billing-action" href="/pagos?vista=vencimientos" aria-label="Gestionar vencimientos">Vencimientos</Link>
                <Link className="billing-action" href="/pagos/comprobantes" aria-label="Revisar comprobantes de pago">Comprobantes</Link>
              </>
            )}
          </nav>
        </header>

        {students.error || snapshot.error || !data ? (
          <section className="billing-panel">
            <h2>{dueDatesView ? "Vencimientos no disponibles" : "Pagos no disponibles"}</h2>
            <p>No pudimos consultar las cuotas. Volvé a intentarlo.</p>
            <Link className="billing-action" href={viewHref}>Reintentar</Link>
          </section>
        ) : (
          <>
            {student && selectedStudent ? (
              <>
                <section className="billing-panel billing-row billing-student" aria-labelledby="billing-student-heading">
                  <div>
                    <h2 id="billing-student-heading">{selectedStudent.first_name} {selectedStudent.last_name}</h2>
                    <p>Estado administrativo: {selectedStudent.active ? "Activo" : "Inactivo"}</p>
                  </div>
                  <div className="billing-actions">
                    <Link className="billing-action" href={viewHref}>Cambiar alumno</Link>
                    <Link className="billing-text-action" href={`/alumnos?id=${student}`} aria-label="Ver ficha administrativa">Ver ficha</Link>
                  </div>
                </section>

                {renewal.unavailable && <section className="billing-panel"><p role="status">No pudimos consultar la renovación.</p></section>}
                {dueDatesView && cycle && (canSetFirstDue || !!cycle.first_due_history?.length)
                  && <section className="billing-panel" aria-labelledby="first-due">
                  <h2 id="first-due">Vencimiento de la primera cuota</h2>
                  {canSetFirstDue && <>
                      <p>{editableFirstDue ? <>Fecha límite vigente <time dateTime={editableFirstDue}>{formatCivilDate(editableFirstDue)}</time></>
                        : "Todavía no hay una fecha límite configurada."}</p>
                      <p>La vigencia de la membresía comienza con el pago completo confirmado.</p>
                      <BillingForm kind="renewal_first_due" studentId={student} month={month} today={today} actorId={user.id}
                        expectedRevision={firstDueRevision} {...(editableFirstDue ? { expectedDue: editableFirstDue } : {})}/>
                    </>}
                  {!!cycle.first_due_history?.length && <details className="billing-period-history">
                    <summary className="billing-text-action">Historial de la primera cuota</summary>
                    <ol className="billing-movements">
                      {cycle.first_due_history.map(entry => <li key={entry.revision}>
                        <strong><time dateTime={entry.due_on}>{formatCivilDate(entry.due_on)}</time></strong>
                        {entry.previous_due && <p>Antes: <time dateTime={entry.previous_due}>{formatCivilDate(entry.previous_due)}</time></p>}
                        <p>{entry.reason}</p>
                        <time dateTime={entry.recorded_at}>{movementTimeFormatter.format(new Date(entry.recorded_at))}</time>
                      </li>)}
                    </ol>
                  </details>}
                </section>}
                {cycle && <section className="billing-panel" aria-labelledby="vigencia">
                  <h2 id="vigencia">Vigencia y renovación</h2>
                  {cycle.state === "review_required" ? <>
                    <p>El historial requiere conciliación antes de abrir otra cuota.</p>
                    {cycle.reconciliation ? <details>
                      <summary>Conciliar pago confirmado</summary>
                      <p>Pago efectivo: <time dateTime={cycle.reconciliation.paid_on}>{formatCivilDate(cycle.reconciliation.paid_on)}</time>.</p>
                      <p>{cycle.reconciliation.decision === "preserve_granted_coverage" ? "Se conserva la vigencia ya otorgada para no modificar renovaciones posteriores." : "La vigencia se calcula desde el pago confirmado y la cuota anterior."} Hasta <time dateTime={cycle.reconciliation.expires_on}>{formatCivilDate(cycle.reconciliation.expires_on)}</time>. No se modifican los pagos ni se cobra nuevamente.</p>
                      {cycle.enabled ? <BillingForm kind="renewal_reconcile" studentId={student} periodId={cycle.reconciliation.period_id}
                        fingerprint={cycle.reconciliation.fingerprint} month={month} today={today} actorId={user.id}/> : <p>La conciliación está pausada.</p>}
                    </details> : transition?.state === "adoptable" ? <details>
                      <summary>Incorporar cuota histórica pagada</summary>
                      <p>Con el pago efectivo del <time dateTime={transition.paid_on}>{formatCivilDate(transition.paid_on)}</time> se registra vigencia hasta el <time dateTime={transition.expires_on}>{formatCivilDate(transition.expires_on)}</time>.</p>
                      <p>El historial se incorpora usando la cuota y los pagos existentes.</p>
                      {transition.enabled
                        ? <BillingForm kind="renewal_adopt" studentId={student} periodId={transition.period_id}
                          fingerprint={transition.fingerprint} month={month} today={today} actorId={user.id}/>
                        : <p>La incorporación está pausada.</p>}
                    </details> : transition && <p>{transitionReasons[transition.state]}</p>}
                  </> : <>
                    <p>Vencimiento confirmado {cycle.expires_on ? <time dateTime={cycle.expires_on}>{formatCivilDate(cycle.expires_on)}</time> : "—"}</p>
                    {!dueDatesView && cycle.enabled && cycle.state === "offered" &&
                      <details><summary>Registrar pago en efectivo</summary>
                        <p>{cycle.balance ? `Saldo ${pesos(cycle.balance)}` : cycle.price ? `Importe ${pesos(cycle.price)}` : ""}</p>
                        <BillingForm key={cycle.expected_previous ?? "first"} kind="renewal_cash" studentId={student}
                          previous={cycle.expected_previous ?? null} month={month} today={today} actorId={user.id}/>
                      </details>}
                    {cycle.enabled && cycle.covered_period_id && cycle.expires_on && cycle.state === "offered" &&
                      <details><summary>Corregir vencimiento</summary>
                        <BillingForm kind="renewal_due" studentId={student} periodId={cycle.covered_period_id}
                          expectedDue={cycle.expires_on} month={month} today={today} actorId={user.id}/>
                      </details>}
                  </>}
                </section>}

                {!dueDatesView && (
                  <section className="billing-periods" aria-labelledby="billing-periods-heading">
                    <h2 id="billing-periods-heading">Períodos y pagos</h2>
                    {data.periods.length ? (
                      data.periods.map(period => (
                        <PeriodCard key={period.id} period={period} studentId={student} actorId={user.id} today={today} month={month}
                          renewal={cycle?.history?.some(item => item.id === period.id) ?? false} />
                      ))
                    ) : <p className="billing-panel">Todavía no hay períodos creados para este alumno.</p>}
                    {!cycle && !renewal.unavailable && <div className="billing-panel">
                      <BillingForm key={`period-${student}`} kind="period" studentId={student} month={month} today={today} actorId={user.id} />
                    </div>}
                  </section>
                )}

                {!cycle && !renewal.unavailable && (currentScheduleResult.error || nextScheduleResult.error || auditResult.error || attemptResult.error || !currentSchedule || !nextSchedule ? (
                  <section className="billing-panel">
                    <h2>Vencimientos no disponibles</h2>
                    <p>No pudimos consultar el calendario individual y su historial.</p>
                  </section>
                ) : (
                  <DueDateManager
                    studentId={student}
                    actorId={user.id}
                    currentMonth={month}
                    currentDay={currentSchedule.due_day}
                    nextDay={nextSchedule.due_day}
                    currentDueOn={data.periods.find(period => period.month === month + "-01")?.due_on ?? null}
                    nextDueOn={data.periods.find(period => period.month === nextMonth + "-01")?.due_on ?? null}
                    history={dueHistory}
                    attempts={attemptResult.data ?? []}
                  />
                ))}
              </>
            ) : (
              <section className="billing-panel billing-student-search" aria-labelledby="billing-search-heading">
                <h2 id="billing-search-heading">Seleccioná un alumno</h2>
                <form action="/pagos" className="billing-search">
                  {dueDatesView && <input type="hidden" name="vista" value="vencimientos" />}
                  <label>
                    Buscar alumno
                    <input type="search" name="q" defaultValue={q} maxLength={100} />
                  </label>
                  <button className="billing-action billing-primary">Buscar</button>
                </form>
                {student && <p>No se encontró el alumno. Buscá para volver a elegir.</p>}
                {!student && (students.data?.length ? (
                  <ul className="billing-results">
                    {students.data.slice(0, 100).map(item => (
                      <li key={item.id}>
                        <Link href={studentHref(item.id)}>
                          <strong>{item.last_name}, {item.first_name}</strong>
                          <small>{item.active ? "Activo" : "Inactivo"}</small>
                          <span aria-hidden="true">›</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : <p>{q ? "No encontramos alumnos para esa búsqueda." : "Todavía no hay alumnos registrados."}</p>)}
                {(students.data?.length ?? 0) > 100 && <p>Mostramos los primeros 100 alumnos. Refiná la búsqueda para ver otros resultados.</p>}
              </section>
            )}

            {!dueDatesView && (
              <details className="billing-panel billing-settings">
                <summary className="billing-text-action">Configurar precio mensual general</summary>
                {data.prices.length ? (
                  <ul>
                    {data.prices.map(price => <li key={price.month}>{price.month.slice(0, 7)}: {pesos(price.cents)}</li>)}
                  </ul>
                ) : <p>Sin precio configurado.</p>}
                <BillingForm kind="price" month={month} today={today} actorId={user.id} />
              </details>
            )}
          </>
        )}
      </div>
    </AdminShell>
  );
}
