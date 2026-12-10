import { countUnreadNotices } from "@/lib/notifications/unread-count";
import Link from "next/link";
import { StudentPageHeading, StudentShell } from "@/components/routines/student-shell";
import { pesos } from "@/lib/payments/money";
import { readRenewal, type RenewalSnapshot } from "@/lib/payments/membership";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { ReceiptUpload } from "@/components/receipts/receipt-upload";
import { transferAmount } from "@/lib/payments/transfer";
import "./transfer.css";
import { receiptState, type Receipt } from "@/lib/receipts/contracts";

export const dynamic = "force-dynamic";

type MembershipPeriod = {
  month: string;
  due_on: string;
  cents: string;
  paid: string;
  balance: string;
  status: "paid" | "overdue" | "pending";
  payments: { paid_on: string; cents: string }[];
};

type Membership = {
  active: boolean;
  last_paid_on: string | null;
  current: MembershipPeriod | null;
  history: MembershipPeriod[];
};

const statuses = { paid: "Al día", overdue: "Vencida", pending: "Pendiente" };
const shortDate = { day: "2-digit", month: "2-digit", year: "2-digit" } as const;
const dateFormat = new Intl.DateTimeFormat("es-AR", { ...shortDate, timeZone: "UTC" });
const receiptDateFormat = new Intl.DateTimeFormat("es-AR", { ...shortDate, timeZone: "America/Argentina/Buenos_Aires" });
const monthFormat = new Intl.DateTimeFormat("es-AR", { month: "long", year: "numeric", timeZone: "UTC" });

function PaymentDate({ value }: { value: string }) {
  const formatter = value.length === 10 ? dateFormat : receiptDateFormat;
  return <time dateTime={value}>{formatter.format(new Date(value))}</time>;
}

type ReceiptPeriod = { id: string; receipts: Receipt[] };

function RenewalDetails({ data, owner, canTransfer }: { data: RenewalSnapshot; owner: string; canTransfer: boolean }) {
  const receipts = data.receipts ?? [];
  const history = data.history ?? [];
  const lastPayment = history.reduce<string | null>((last, cycle) =>
    cycle.last_paid_on && (!last || cycle.last_paid_on > last) ? cycle.last_paid_on : last, null);
  const receipt = receipts.find(item => item.state === "pending") ?? receipts[0]
    ?? (!data.period_id ? history.find(cycle => cycle.id === data.covered_period_id)?.receipts?.[0] : undefined);
  const days = data.days_remaining;
  const offered = data.state === "offered";
  const canSubmit = data.active && data.enabled && (data.state === "open" || offered)
    && !receipts.some(item => item.state === "pending");
  const state = data.state === "review_required" ? "Requiere conciliación"
    : !data.active ? "Inactiva" : days == null ? "Sin vigencia confirmada"
      : days < 0 ? "Vencida" : days <= 3 ? "Próxima a vencer" : "Al día";
  return <>
    <div className="membership-summary">
      <section className="membership-card membership-current" aria-labelledby="renewal-title">
        <h2 id="renewal-title">{offered ? "Cuota de renovación" : "Tu cuota"}</h2>
        <dl className="membership-details membership-payment-facts">
          <div className="membership-balance">
            <dt>{offered ? "Importe para renovar" : "Saldo pendiente"}</dt>
            <dd>{offered && data.price ? pesos(data.price) : data.balance ? pesos(data.balance) : "Sin cuota abierta"}</dd>
          </div>
          {data.due_on && <div><dt>{data.first_due_on ? "Fecha límite de la primera cuota" : "Vencimiento de la cuota"}</dt><dd><PaymentDate value={data.due_on}/></dd></div>}
          {!offered && data.price && <div><dt>Importe original</dt><dd>{pesos(data.price)}</dd></div>}
        </dl>
        {offered && <p>La cuota de renovación todavía no está abierta.</p>}
        {!data.enabled && <p>La apertura de cuotas está pausada.</p>}
        {canSubmit && <ReceiptUpload key={`${owner}:${data.period_id ?? data.expected_previous ?? "first"}`}
          period={data.period_id ?? null} expectedPrevious={data.expected_previous ?? null} owner={owner}
          cents={transferAmount(data) ?? undefined} due={data.due_on} canTransfer={canTransfer}/>}
        {receipt && <div className="membership-records">
          <strong className="student-status" data-status={receipt.state}>
            {receipt.state === "pending" ? "Pendiente de aprobación" : receiptState[receipt.state]}
          </strong>
          {receipt.state === "pending" && <p>El gimnasio tiene que confirmar el pago para actualizar tu membresía.</p>}
          <a className="student-text-link" href={`/api/comprobantes?id=${receipt.id}`} target="_blank" rel="noopener noreferrer">Abrir comprobante</a>
        </div>}
      </section>
      <section className="membership-card membership-account">
        <h2>Estado de membresía</h2>
        <dl>
          <div><dt>Membresía</dt><dd>{state}</dd></div>
          <div><dt>Último pago confirmado</dt><dd>{lastPayment ? <PaymentDate value={lastPayment}/> : "—"}</dd></div>
          <div><dt>Próximo vencimiento</dt><dd>{data.expires_on ? <PaymentDate value={data.expires_on}/> : "—"}</dd></div>
          <div><dt>Días restantes</dt><dd>{days == null ? "—" : Math.max(0, days)}</dd></div>
        </dl>
      </section>
    </div>
    <section className="membership-history"><h2>Historial de cuotas</h2>
      {!history.length && <p>Todavía no hay cuotas de renovación.</p>}
      {history.map(cycle => <details className="membership-card" key={cycle.id}>
        <summary>
          <span><PaymentDate value={cycle.due_on}/></span>
          <span className="student-status">{cycle.state === "settled" ? "Pagada" : "Pendiente"}</span>
        </summary>
        <dl className="membership-details">
          <div><dt>Importe</dt><dd>{pesos(cycle.cents)}</dd></div>
          <div><dt>Saldo</dt><dd>{pesos(cycle.balance)}</dd></div>
          {cycle.expires_on && <div><dt>Vigencia hasta</dt><dd><PaymentDate value={cycle.expires_on}/></dd></div>}
        </dl>
        {!!cycle.receipts?.length && <ul>
          {cycle.receipts.map(item => <li key={item.id}>
            <a href={`/api/comprobantes?id=${item.id}`} target="_blank" rel="noopener noreferrer">
              Comprobante del <PaymentDate value={item.submitted_at}/> · {receiptState[item.state]}
            </a>
          </li>)}
        </ul>}
      </details>)}
    </section>
  </>;
}

function PeriodDetails({ period, files, owner }: { period: MembershipPeriod; files?: ReceiptPeriod | undefined; owner: string }) {
  return <>
    <dl className="membership-details">
      <div className="membership-balance"><dt>Saldo pendiente</dt><dd>{pesos(period.balance)}</dd></div>
      <div><dt>Vencimiento</dt><dd><PaymentDate value={period.due_on}/></dd></div>
      <div><dt>Importe de la cuota</dt><dd>{pesos(period.cents)}</dd></div>
      <div><dt>Total pagado</dt><dd>{pesos(period.paid)}</dd></div>
    </dl>
    {period.payments.length > 0 && <section className="membership-records">
      <h3>Pagos confirmados</h3>
      <ul className="membership-payment-list">
        {period.payments.map((payment, index) => (
          <li key={index} className="membership-payment-row">
            <PaymentDate value={payment.paid_on}/><strong>{pesos(payment.cents)}</strong>
          </li>
        ))}
      </ul>
    </section>}
    {files && <section className="membership-records" aria-label="Comprobantes del período">
      <h3>Comprobantes</h3>
      {!files.receipts.length && <p>Todavía no presentaste comprobantes para esta cuota.</p>}
      {!!files.receipts.length && <ul className="membership-payment-list">
        {files.receipts.map(receipt => <li key={receipt.id}>
          <strong className="student-status" data-status={receipt.state}>{receipt.state === "pending" ? "Pendiente de aprobación" : receiptState[receipt.state]}</strong>
          <p>Presentado el <PaymentDate value={receipt.submitted_at}/></p>
          {receipt.resolved_at && <p>Resuelto el <PaymentDate value={receipt.resolved_at}/></p>}
          {receipt.rejection_reason && <p>Motivo del rechazo: {receipt.rejection_reason}</p>}
          <a href={`/api/comprobantes?id=${receipt.id}`} target="_blank" rel="noopener noreferrer">Abrir comprobante</a>
        </li>)}
      </ul>}
      {BigInt(period.balance) > 0n && !files.receipts.some(receipt => receipt.state === "pending") &&
        <ReceiptUpload key={`${owner}:${files.id}`} period={files.id} owner={owner} cents={period.balance} due={period.due_on}/>}
    </section>}
  </>;
}

export default async function MembershipPage({ searchParams }: { searchParams: Promise<{ comprobante?: string }> }) {
  if (!productConfig()) return <main className="shell"><h1>Acceso no disponible</h1></main>;
  const client = await userClient(true);
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) return <main className="shell"><h1>Ingresá para continuar</h1><Link href="/ingresar">Ingresar</Link></main>;
  const profile = await client.from("cueva_profiles").select("role").maybeSingle();
  if (profile.error || profile.data?.role !== "alumno") {
    return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Mi cuenta</Link></main>;
  }

  const [renewal, { data: snapshot, error: readError }, receiptPeriods, unread] = await Promise.all([
    readRenewal(client, null),
    client.rpc("cueva_membership_snapshot"),
    client.rpc("cueva_receipt_periods"),
    countUnreadNotices(client),
  ]);
  const data = snapshot as Membership | null;
  const files = receiptPeriods.error ? null : receiptPeriods.data as Record<string, ReceiptPeriod> | null;
  const needsReview = renewal.snapshot?.state === "review_required";
  const currentRenewal = needsReview && !renewal.snapshot?.history?.length ? null : renewal.snapshot;
  const destination = currentRenewal && transferAmount(currentRenewal)
    ? await client.rpc("cueva_transfer_destination", { p_admin: false }) : null;
  const shareFallback = (await searchParams)?.comprobante === "no-disponible";
  return <StudentShell active="membresia" unread={unread}>
    <StudentPageHeading title="Mi Membresía" />
    {shareFallback && <p className="student-note" role="status">No pudimos recuperar el archivo compartido. Cargalo desde Archivos o Galería.</p>}
    {needsReview && <p className="student-note" role="status">El gimnasio tiene que revisar tu historial antes de abrir otra cuota.</p>}
    {renewal.unavailable || (!currentRenewal && (readError || !data)) ? <section className="student-card">
      <div><h2>No pudimos cargar tu membresía</h2><p>Si el problema continúa, consultá con el gimnasio.</p></div>
      <Link className="student-text-link" href="/mi-membresia">Reintentar</Link>
    </section> : currentRenewal ? <RenewalDetails data={currentRenewal} owner={user.id} canTransfer={Boolean(destination?.data && !destination.error)}/> : data ? <>
      {!files && <p className="student-note" role="status">Los comprobantes no están disponibles por el momento.</p>}
      <div className="membership-summary">
        <section className="membership-card membership-current" aria-labelledby="membership-current-title">
          <div className="student-card-heading">
            <h2 id="membership-current-title">Cuota de este mes</h2>
            {data.current && <span className="student-status" data-status={data.current.status}>{statuses[data.current.status]}</span>}
          </div>
          {data.current ? <PeriodDetails period={data.current} files={files?.[data.current.month]} owner={user.id}/> : <p>El gimnasio todavía no registró la cuota de este mes.</p>}
        </section>
        <section className="membership-card membership-account">
          <h2>Estado de membresía</h2>
          <dl>
            <div><dt>Membresía</dt><dd>{data.active ? "Activa" : "Inactiva"}</dd></div>
            <div><dt>Último pago confirmado</dt><dd>{data.last_paid_on ? <PaymentDate value={data.last_paid_on}/> : "Todavía no hay pagos"}</dd></div>
          </dl>
        </section>
      </div>
      <section className="membership-history"><h2>Historial de cuotas</h2>
        {data.history.length === 0 && <p>Todavía no hay cuotas de meses anteriores.</p>}
        {data.history.map(period => <details className="membership-card" key={period.month}>
          <summary>
            <span>{monthFormat.format(new Date(period.month))}</span>
            <span className="student-status" data-status={period.status}>{statuses[period.status]}</span>
          </summary>
          <PeriodDetails period={period} files={files?.[period.month]} owner={user.id}/>
        </details>)}
      </section>
    </> : null}
  </StudentShell>;
}
