import Link from "next/link";
import { redirect } from "next/navigation";
import { RoutineShell } from "@/components/routines/routine-shell";
import { RetryRoutineLoad, RoutineRemoval } from "@/components/routines/routine-removal";
import { readRoutineStates } from "@/lib/routines/active";
import { studentSearchFilter } from "@/lib/students/search";
import { studentAdmin } from "@/lib/students/server";
import { routineLabels } from "@/lib/students/overview";
import "./rutinas.css";

export const dynamic = "force-dynamic";

export default async function Routines({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  if (typeof params.alumno === "string") {
    const { StudentRoutine } = await import("@/components/routines/student-routine");
    return <StudentRoutine id={params.alumno}/>;
  }
  if (typeof params.id === "string") redirect(`/rutinas/plantillas?${new URLSearchParams({ id: params.id })}`);
  const client = await studentAdmin();
  if (!client) return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Volver a mi cuenta</Link></main>;

  const choosing = params.nueva === "1";
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const pageNumber = typeof params.pagina === "string" ? Number(params.pagina) : 0;
  const page = Number.isSafeInteger(pageNumber) && pageNumber >= 0 && pageNumber <= 10000 ? pageNumber : 0;
  const pageSize = 50;
  const listUrl = (number: number) => {
    const search = new URLSearchParams();
    if (choosing) search.set("nueva", "1");
    if (q) search.set("q", q);
    if (number) search.set("pagina", String(number));
    return search.size ? `/rutinas?${search}` : "/rutinas";
  };

  let query = client.from("cueva_students").select("id,first_name,last_name,active")
    .order("last_name").order("first_name").order("id").range(pageSize * page, pageSize * page + pageSize);
  if (choosing) query = query.eq("active", true);
  if (q) query = query.or(studentSearchFilter(q));
  const [{ data: { user } }, result] = await Promise.all([client.auth.getUser(), query]);
  const rows = result.data?.slice(0, pageSize) ?? [];
  const active = await readRoutineStates(client, rows.map(row => row.id));
  const states = new Map(active.data.map(state => [state.student_id, state]));

  return <RoutineShell email={user?.email ?? "Cuenta de CUEVA"}>
    <div className="billing-page routine-admin-page">
      <header className="billing-row billing-header">
        <div>
          <h1>{choosing ? "Nueva rutina" : "Rutinas"}</h1>
          <p>{choosing ? "Elegí un alumno para empezar el borrador." : "Revisá y publicá las rutinas de tus alumnos."}</p>
        </div>
        <nav className="billing-actions billing-header-actions" aria-label="Gestión de rutinas">
          {choosing ? <Link className="billing-action" href="/rutinas">Volver a Rutinas</Link>
            : <Link className="billing-action billing-primary" href="/rutinas?nueva=1">Nueva rutina</Link>}
          <Link className="billing-action" href="/rutinas/plantillas">Plantillas</Link>
          <Link className="billing-action" href="/ejercicios">Ejercicios</Link>
        </nav>
      </header>
      <section className="billing-panel billing-student-search" aria-labelledby="routine-search">
        <h2 id="routine-search" tabIndex={-1}>Alumnos</h2>
        <form action="/rutinas" className="billing-search">
          {choosing && <input type="hidden" name="nueva" value="1"/>}
          <label>Buscar alumno<input name="q" type="search" defaultValue={q} maxLength={100}/></label>
          <button className={choosing ? "billing-action billing-primary" : "billing-action"}>Buscar</button>
        </form>
        {result.error ? <div className="billing-actions"><p role="alert">No pudimos cargar los alumnos.</p><RetryRoutineLoad/></div> : <>
          {active.error && <div className="billing-actions"><p role="alert">No pudimos cargar el estado de las rutinas.</p><RetryRoutineLoad/></div>}
          {rows.length ? <ul className="routine-roster">
            {rows.map(row => {
              const state = states.get(row.id);
              const status = !state ? "unknown" : state.publication_id ? "published"
                : state.draft_revision > state.retired_revision ? "draft" : "missing";
              return <li className="billing-row routine-roster-item" key={row.id}>
                <div>
                  <strong>{row.first_name} {row.last_name}</strong>
                  <p>{routineLabels[status]}{!row.active && " · Ficha inactiva"}</p>
                </div>
                <div className="billing-actions">
                  <Link className="billing-action" href={`/rutinas?alumno=${row.id}`}>
                    {status === "missing" ? "Crear rutina" : "Abrir rutina"}
                  </Link>
                  {state && (status === "draft" || status === "published") && <RoutineRemoval listHeading="routine-search"
                    target={{ kind: "routine", id: row.id, name: `${row.first_name} ${row.last_name}`,
                      revision: state.draft_revision, publication: state.publication_id }}/>}
                </div>
              </li>;
            })}
          </ul> : <p>{q ? "No encontramos alumnos para tu búsqueda." : "Todavía no hay alumnos para mostrar."}</p>}
          {(page > 0 || (result.data?.length ?? 0) > pageSize) && <nav className="billing-actions" aria-label="Páginas de alumnos">
            {page > 0 && <Link className="billing-action" href={listUrl(page - 1)}>Página anterior</Link>}
            {(result.data?.length ?? 0) > pageSize && <Link className="billing-action" href={listUrl(page + 1)}>Página siguiente</Link>}
          </nav>}
        </>}
      </section>
    </div>
  </RoutineShell>;
}
