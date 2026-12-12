import Link from "next/link";
import { readRenewal, renewalInterfaceEnabled, type RenewalSnapshot } from "@/lib/payments/membership";
import { AdminShell } from "@/components/dashboard/admin-dashboard";
import { BrandMark } from "@/components/brand/brand-mark";
import { DeleteStudentAction } from "@/components/students/delete-student-action";
import { InvitationAction } from "@/components/students/invitation-action";
import { StudentForm, type Student } from "@/components/students/student-form";
import { ThemePicker } from "@/components/theme/theme-picker";
import { buenosAiresDate } from "@/lib/students/date";
import { studentSearchFilter } from "@/lib/students/search";
import { studentAdmin } from "@/lib/students/server";
import { accessLabels, loadStudentOverviews, quotaLabels, routineLabels, unavailableOverview, type StudentOverview } from "@/lib/students/overview";
import { pesos } from "@/lib/payments/money";
import { productConfig } from "@/lib/product-auth/server";
import "./alumnos.css";

export const dynamic = "force-dynamic";

const invitationLabels: Partial<Record<string, string>> = {
  blocked: "Pendiente de habilitar correo general",
  sent: "Enviada",
  self_registered: "Registro personal confirmado",
  processing: "En proceso; revisar si no finaliza",
  review: "Requiere revisión antes de reenviar",
  failed: "No enviada; se puede reintentar",
};

function StudentStatus({ active, id }: { active: boolean; id?: string }) {
  return <span className="students-status" id={id} data-active={active}>{active ? "Activo" : "Inactivo"}</span>;
}

type FilterKey = "estado" | "cuota" | "rutina" | "acceso";
const filterOptions: Record<FilterKey, { label: string; values: [string, string][] }> = {
  estado: { label: "Estado administrativo", values: [["active", "Activos"], ["inactive", "Inactivos"]] },
  cuota: { label: "Cuota del mes", values: Object.entries(quotaLabels) },
  rutina: { label: "Rutina", values: [...Object.entries(routineLabels), ["unpublished", "Sin publicar"]] },
  acceso: { label: "Acceso a CUEVA", values: Object.entries(accessLabels) },
};
const filterKeys = Object.keys(filterOptions) as FilterKey[];
type Filters = Record<FilterKey, string>;
function statusMatches(overview: StudentOverview, filters: Filters) {
  return (!filters.cuota || overview.quota === filters.cuota)
    && (!filters.rutina || (filters.rutina === "unpublished" ? overview.routine === "draft" || overview.routine === "missing" : overview.routine === filters.rutina))
    && (!filters.acceso || overview.access === filters.acceso);
}
function OverviewChips({ overview, id }: { overview: StudentOverview; id: string }) {
  return <span className="students-overview-chips" id={id}>
    <span data-state={overview.quota}>Cuota: {quotaLabels[overview.quota]}</span>
    <span data-state={overview.routine}>Rutina: {routineLabels[overview.routine]}</span>
    <span data-state={overview.access}>Acceso: {accessLabels[overview.access]}</span>
  </span>;
}
function StudentList({ rows, q, withoutRoutine, filtered, filteredExtra, clearSearchHref, backContext, overviews, incomplete }: { rows: Student[]; q: string; withoutRoutine: boolean; filtered: boolean; filteredExtra: boolean; clearSearchHref: string; backContext: string; overviews: Map<string, StudentOverview>; incomplete: boolean }) {
  const hasUnreadable = [...overviews.values()].some(value => value.quota === "unknown" || value.routine === "unknown" || value.access === "unknown");
  if (incomplete) return <section className="students-panel students-result"><h2>Refiná la búsqueda</h2><p role="alert">No podemos confirmar todos los resultados de la búsqueda inicial (límite de 150 alumnos). Agregá un nombre o estado administrativo para aplicar los filtros sin omitir resultados.</p></section>;
  const warning = hasUnreadable ? <p role="status">Algunos estados no están disponibles. Si aplicaste filtros por esos estados, las coincidencias no confirmadas se excluyen salvo que hayas elegido No disponible.</p> : null;
  if (!rows.length) return (
    <section className="students-panel students-result">
      <h2>{q ? "No encontramos coincidencias" : withoutRoutine && !filteredExtra ? "No hay alumnos activos sin rutina" : filtered ? "No hay coincidencias con los filtros" : "Todavía no hay alumnos"}</h2>
      <p>{q ? "Probá con otro nombre, apellido, correo o DNI." : withoutRoutine && !filteredExtra ? "Todos los alumnos activos tienen una rutina publicada, o no hay alumnos activos." : filtered ? "Probá cambiando los filtros." : "Registrá la primera ficha desde Nuevo alumno."}
      {warning}</p>
      {q && <Link className="students-action" href={clearSearchHref} tabIndex={0}>Limpiar búsqueda</Link>}
    </section>
  );

  return (
    <>
      <div className="students-list-heading">
        <h2 id="students-results">{q ? "Resultados de búsqueda" : "Fichas administrativas"}</h2>
        {q && <Link className="students-action" href={clearSearchHref} tabIndex={0}>Limpiar búsqueda</Link>}
      </div>
      {warning}
      <ul className="student-list students-list" aria-labelledby="students-results">
        {rows.slice(0, 100).map(row => (
          <li key={row.id}>
            <Link href={`/alumnos?id=${row.id}${backContext}`} tabIndex={0}
              aria-labelledby={`student-name-${row.id}`}
              aria-describedby={`student-email-${row.id} student-status-${row.id} student-overview-${row.id}`}>
              <span className="students-row-identity">
                <strong id={`student-name-${row.id}`}>{row.last_name}, {row.first_name}</strong>
                <span className="students-row-email" id={`student-email-${row.id}`}>{row.email}</span>
                <OverviewChips id={`student-overview-${row.id}`} overview={overviews.get(row.id) ?? unavailableOverview} />
              </span>
              <span className="students-row-end">
                <StudentStatus active={row.active} id={`student-status-${row.id}`} />
                <span className="students-muted" aria-hidden="true">→</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {rows.length > 100 && <p>Mostramos los primeros 100 resultados. Refiná la búsqueda para encontrar una ficha.</p>}
    </>
  );
}

function StudentProfile({ student, overview, saved, invitationResult, invitationState, invitationError, invitationHasAccount, recoveryAllowed, recoveryResult, eligibility, renewal }: {
  student: Student;
  overview: StudentOverview;
  saved: boolean;
  invitationResult: string;
  invitationState: string | undefined;
  invitationError: boolean;
  invitationHasAccount: boolean;
  recoveryAllowed: boolean;
  recoveryResult: string;
  eligibility: string;
  renewal: RenewalSnapshot | null;
}) {
  const { id, first_name, last_name, email, dni, joined_on, active } = student;
  const nextDue = renewal?.expires_on ?? renewal?.first_due_on;
  const lastPayment = renewal?.history?.map(item => item.last_paid_on).filter((date): date is string => !!date).sort().at(-1);
  return (
    <>
      {saved && <p className="students-feedback" role="status">Ficha guardada correctamente.</p>}
      <nav className="students-profile-actions" aria-label="Acciones de la ficha">
        <Link className="students-action students-primary" href={`/alumnos?id=${id}&editar=1`} tabIndex={0}>Editar ficha</Link>
        <Link className="students-action" href={`/rutinas?alumno=${id}`} tabIndex={0}>Rutina</Link>
        <Link className="students-action" href={`/pagos?alumno=${id}`} tabIndex={0}>Pagos y cuotas</Link>
      </nav>
      <section className="students-panel" aria-labelledby="students-overview">
        <h2 id="students-overview">Resumen del alumno</h2>
        <dl className="students-overview-grid">
          <div><dt>Estado administrativo</dt><dd><StudentStatus active={active} /></dd></div>
          {renewal ? <>
            <div><dt>Membresía</dt><dd>{renewal.state === "review_required" ? "Requiere conciliación" : !active ? "Inactiva" : renewal.days_remaining == null ? "Sin vigencia confirmada" : renewal.days_remaining < 0 ? "Vencida" : "Al día"}</dd></div>
            <div><dt>Último pago</dt><dd>{lastPayment ? <time dateTime={lastPayment}>{lastPayment}</time> : "—"}</dd></div>
            <div><dt>Próximo vencimiento</dt><dd>{nextDue ? <time dateTime={nextDue}>{nextDue}</time> : "—"}</dd></div>
            <div><dt>Saldo</dt><dd>{renewal.balance ? pesos(renewal.balance) : "—"}</dd></div>
          </> : <div><dt>Cuota del mes</dt><dd>{quotaLabels[overview.quota]}</dd>{overview.balance !== null && <dd>Saldo: {pesos(overview.balance)}</dd>}{overview.dueOn && <dd>Vence: <time dateTime={overview.dueOn}>{overview.dueOn}</time></dd>}</div>}
          <div><dt>Rutina</dt><dd>{routineLabels[overview.routine]}</dd></div>
          <div><dt>Acceso a CUEVA</dt><dd>{accessLabels[overview.access]}</dd></div>
        </dl>
        {renewal && <Link className="students-action" href={`/pagos?alumno=${id}#vigencia`}>Ver historial y corregir vencimiento</Link>}
      </section>
      <section className="students-panel" aria-labelledby="students-details">
        <h2 id="students-details">Datos de la ficha</h2>
        <dl className="students-details">
          <div><dt>Correo electrónico</dt><dd>{email}</dd></div>
          <div><dt>DNI</dt><dd>{dni ?? "No informado"}</dd></div>
          <div><dt>Fecha de alta</dt><dd><time dateTime={joined_on}>{joined_on}</time></dd></div>
          <div><dt>Estado administrativo</dt><dd><StudentStatus active={active} /></dd></div>
        </dl>
      </section>
      <section className="students-panel students-invitation" aria-labelledby="students-invitation">
        <h2 id="students-invitation">Acceso a CUEVA</h2>
        <p>Invitación: {invitationError ? "estado no disponible" : invitationLabels[invitationState ?? ""] ?? "No solicitada"}</p>
        {invitationResult === "blocked" && <p role="status">Ficha guardada. El correo general todavía no está habilitado; invitación pendiente.</p>}
        {invitationResult === "existing" && <p role="status">Ya existe una cuenta con ese correo. No se vinculó automáticamente; requiere revisión.</p>}
        {["unavailable", "failed", "review"].includes(invitationResult) && <p role="status">Ficha guardada; la invitación no se confirmó. Consultá el estado antes de reintentar.</p>}
        <InvitationAction id={id} {...(invitationState ? { state: invitationState } : {})} />
        {recoveryResult === "enviada" && <p className="students-feedback" role="status">Se envió un enlace de recuperación al correo de esta ficha.</p>}
        {!invitationError && (invitationState === "sent" || invitationState === "self_registered") && invitationHasAccount && recoveryAllowed && (
          <details className="students-recovery">
            <summary>Recuperar acceso del alumno</summary>
            <p>Si el alumno olvidó su contraseña o no puede ingresar, podés enviarle un enlace de recuperación. Su sesión anterior dejará de tener acceso hasta que complete el proceso. Evitá repetir el envío si hay una solicitud pendiente.</p>
            <form method="post" action="/api/acceso/admin-recuperar">
              <input type="hidden" name="email" value={email} />
              <button className="students-action" type="submit">Enviar enlace de recuperación</button>
            </form>
          </details>
        )}
      </section>
      <section className="students-panel students-danger" aria-labelledby="students-delete">
        <h2 id="students-delete">Eliminar ficha</h2>
        <DeleteStudentAction id={id} email={email} name={`${first_name} ${last_name}`} eligibility={eligibility} />
      </section>
    </>
  );
}

export default async function Students({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const client = await studentAdmin();
  if (!client) return <main className="shell"><h1>Acceso restringido</h1><p>Esta sección requiere una cuenta de administrador habilitada.</p><Link href="/cuenta">Volver a mi cuenta</Link></main>;
  const { data: { user } } = await client.auth.getUser();
  if (!user) return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Volver a mi cuenta</Link></main>;
  const email = user.email ?? "Cuenta de CUEVA";
  const fullName = user.user_metadata?.full_name;
  const displayName = typeof fullName === "string" && fullName.trim() ? fullName.trim() : email;

  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const id = typeof params.id === "string" && /^[0-9a-f-]{36}$/i.test(params.id) ? params.id : null;
  const isNew = !!params.nuevo;
  const isEdit = !!id && !!params.editar && !isNew;
  const isList = !id && !isNew;
  const shortcut = params.filtro === "activos-sin-rutina";
  const withoutRoutine = isList && shortcut;
  const filters = Object.fromEntries(filterKeys.map(key => [key, typeof params[key] === "string" && filterOptions[key].values.some(([value]) => value === params[key]) ? params[key] : ""])) as Filters;
  const stateFilter = withoutRoutine ? "active" : filters.estado;
  const derivedFilter = isList && !!(filters.cuota || filters.rutina || filters.acceso);
  const filtered = withoutRoutine || !!stateFilter || derivedFilter;
  const studentHref = id ? `/alumnos?id=${id}` : "/alumnos";
  const applied = new URLSearchParams();
  if (shortcut) applied.set("filtro", "activos-sin-rutina");
  for (const key of filterKeys) if (filters[key]) applied.set(key, filters[key]);
  const clearSearchHref = applied.size ? `/alumnos?${applied}` : "/alumnos";
  const backContext = new URLSearchParams(applied);
  if (applied.size && q) backContext.set("q", q);
  const backHref = backContext.size ? `/alumnos?${backContext}` : "/alumnos";
  const clearFilterHref = q ? `/alumnos?${new URLSearchParams({ q })}` : "/alumnos";
  // Bound the expensive status scan to the intended gym size. Never silently
  // filter a truncated candidate set.
  const limit = derivedFilter ? 151 : 101;
  // Separate literal selects keep PostgREST's TypeScript parser accurate.
  // The anti-join filters before the limit and returns no publication rows.
  const filteredQuery = client.from("cueva_students")
    .select("id,first_name,last_name,email,dni,joined_on,active,cueva_active_routine_publications(student_id)", derivedFilter ? { count: "exact" } : {})
    .eq("active", true).is("cueva_active_routine_publications", null)
    .order("last_name").order("id").limit(limit);
  const normalQuery = client.from("cueva_students")
    .select("id,first_name,last_name,email,dni,joined_on,active", derivedFilter ? { count: "exact" } : {})
    .order("last_name").order("id").limit(limit);
  if (isList && stateFilter) normalQuery.eq("active", stateFilter === "active");
  const { data, error, count } = withoutRoutine
    ? await (q ? filteredQuery.or(studentSearchFilter(q)) : filteredQuery)
    : await (id ? normalQuery.eq("id", id) : q ? normalQuery.or(studentSearchFilter(q)) : normalQuery);
  const candidates: Student[] = data ?? [];
  const incomplete = derivedFilter && (count === null || count !== candidates.length || candidates.length > 150);
  const visibleCandidates = isList && !derivedFilter ? candidates.slice(0, 100) : candidates;
  const overviews = !error && !isNew && !isEdit && !incomplete
    ? await loadStudentOverviews(client, visibleCandidates.map(row => row.id), buenosAiresDate())
    : new Map<string, StudentOverview>();
  const rows = derivedFilter && !incomplete ? candidates.filter(row => statusMatches(overviews.get(row.id) ?? unavailableOverview, filters)) : candidates;
  const student = id ? rows[0] : undefined;
  const isProfile = !error && student && !isNew && !isEdit;
  const title = isNew ? "Nuevo alumno" : isEdit ? "Editar ficha" : isProfile ? `${student.first_name} ${student.last_name}` : "Alumnos";

  let content;
  if (error) {
    const retry = new URLSearchParams();
    if (id) retry.set("id", id);
    if (q) retry.set("q", q);
    for (const [key, value] of applied) retry.set(key, value);
    if (isNew) retry.set("nuevo", "1");
    if (isEdit) retry.set("editar", "1");
    content = (
      <section className="students-panel students-result">
        <h2>Gestión no disponible</h2>
        <p role="alert">No pudimos cargar los alumnos. Intentá nuevamente.</p>
        <a className="students-action" href={retry.size ? `/alumnos?${retry}` : "/alumnos"} tabIndex={0}>Reintentar</a>
      </section>
    );
  } else if (isNew) {
    content = <StudentForm key="nuevo" defaultJoinedOn={buenosAiresDate()} />;
  } else if (isEdit && student) {
    content = <StudentForm key={student.id} student={student} defaultJoinedOn={buenosAiresDate()} />;
  } else if (isProfile) {
    const [invitation, deletion, renewal] = await Promise.all([
      client.from("cueva_student_invitations").select("state,user_id").eq("student_id", student.id).maybeSingle(),
      client.rpc("cueva_delete_empty_student", { p_student: student.id, p_expected_email: student.email, p_confirm: false }),
      readRenewal(client, student.id),
    ]);
    content = <StudentProfile student={student} overview={overviews.get(student.id) ?? unavailableOverview} saved={!!params.guardado} invitationResult={String(params.invitacion)}
      invitationState={invitation.data?.state} invitationError={!!invitation.error}
      invitationHasAccount={!!invitation.data?.user_id} recoveryAllowed={!productConfig()?.ownerOnly}
      recoveryResult={typeof params.recuperacion === "string" ? params.recuperacion : ""}
      eligibility={deletion.error ? "unavailable" : String(deletion.data ?? "unavailable")} renewal={renewal.snapshot} />;
  } else if (id) {
    content = <section className="students-panel students-result"><h2>No se encontró la ficha</h2></section>;
  } else {
    content = <StudentList rows={rows} q={q} withoutRoutine={withoutRoutine} filtered={filtered} filteredExtra={derivedFilter} clearSearchHref={clearSearchHref} backContext={backContext.size ? `&${backContext}` : ""} overviews={overviews} incomplete={incomplete} />;
  }

  return (
    <AdminShell displayName={displayName} email={email} role="Administrador"
      logo={<BrandMark size={42} />} themePicker={<ThemePicker />} active="alumnos">
      <div className="students-page">
        {!isList && (
          <Link className="students-back" href={isEdit && student && !error ? studentHref : backHref} tabIndex={0}>
            <span aria-hidden="true">←</span> {isEdit && student && !error ? "Volver a la ficha" : "Volver a Alumnos"}
          </Link>
        )}
        <header className="students-heading">
          <h1>{title}</h1>
          {isList && <Link className="students-action students-primary" href="/alumnos?nuevo=1" tabIndex={0}>Nuevo alumno</Link>}
        </header>
        {params.eliminado === "1" && !id && <p className="students-feedback" role="status">La ficha fue eliminada correctamente.</p>}
        {isList && (
          <>
          <form className="student-search students-search" action="/alumnos" method="get">
            {filterKeys.filter(key => filters[key]).map(key => <input key={key} type="hidden" name={key} value={filters[key]} />)}
            {withoutRoutine && <>
              <input type="hidden" name="filtro" value="activos-sin-rutina" />
              <div className="students-active-filter">
                <span><strong>Activos sin rutina</strong><small>Sin una rutina publicada</small></span>
                <Link className="students-action" href={clearFilterHref}>Quitar filtro</Link>
              </div>
            </>}
            <label htmlFor="students-query">Buscar alumnos</label>
            <div className="students-search-controls">
              <input id="students-query" name="q" key={q} defaultValue={q} placeholder="Nombre, apellido, correo o DNI" />
              <button className="students-action students-primary" type="submit">Buscar</button>
            </div>
          </form>
          <form className="students-search students-filter-form" action="/alumnos" method="get">
            {q && <input type="hidden" name="q" value={q} />}
            <div className="students-filter-grid">
              {filterKeys.map(key => <div className="students-filter-field" key={key}>
                <label htmlFor={`students-filter-${key}`}>{key === "cuota" && renewalInterfaceEnabled()
                  ? "Estado de membresía" : filterOptions[key].label}</label>
                <select id={`students-filter-${key}`} name={key} defaultValue={withoutRoutine && key === "estado" ? "active" : withoutRoutine && key === "rutina" ? "unpublished" : filters[key]}>
                  <option value="">Todos</option>
                  {filterOptions[key].values.filter(([value]) => key !== "cuota" || renewalInterfaceEnabled()
                    || (value !== "inactive" && value !== "review"))
                    .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>)}
            </div>
            <div className="students-filter-actions">
              <button className="students-action students-primary" type="submit">Aplicar filtros</button>
              {filtered && !withoutRoutine && <Link className="students-action" href={clearFilterHref}>Quitar filtros</Link>}
            </div>
          </form>
          </>
        )}
        {content}
      </div>
    </AdminShell>
  );
}
