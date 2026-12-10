import { randomUUID } from "node:crypto";
import Link from "next/link";
import { routineReadIsConsistent } from "@/lib/routines/request";
import { studentAdmin } from "@/lib/students/server";
import { NoteEditor } from "@/components/routines/note-editor";
import { RetryRoutineLoad, RoutineRemoval } from "@/components/routines/routine-removal";
import { RoutineShell } from "@/components/routines/routine-shell";
import { uuid, type Template } from "@/lib/routines/types";
import "../rutinas.css";

export const dynamic = "force-dynamic";
export default async function Templates({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const client = await studentAdmin();
  if (!client) return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Volver a mi cuenta</Link></main>;
  const { data: { user } } = await client.auth.getUser();
  const params = await searchParams;
  const id = typeof params.id === "string" && uuid.test(params.id) ? params.id : null;
  const rawPage = typeof params.pagina === "string" ? Number(params.pagina) : 0;
  const page = Number.isSafeInteger(rawPage) && rawPage >= 0 && rawPage <= 10000 ? rawPage : 0;
  const result = id ? await client.from("cueva_routine_templates").select("id,title,content,revision,plan").eq("id", id) : await client.from("cueva_routine_templates").select("id,title,revision").order("title").order("id").range(page * 100, page * 100 + 100);
  const textResult = id ? await client.from("cueva_routine_text_drafts")
    .select("format,text_content,block_content,mentions,revision").eq("kind","template").eq("owner_id",id).maybeSingle() : null;
  const selected = result.data?.[0] as Template | undefined;
  const selectedInitial = selected ? {
    ...selected,
    content: textResult?.data?.block_content ?? selected.content,
    format: textResult?.data?.format ?? "blocks",
    text_content: textResult?.data?.text_content ?? "",
    mentions: textResult?.data?.mentions ?? [],
  } as Template : undefined;
  return <RoutineShell email={user?.email ?? "Cuenta de CUEVA"}>
    <div className="billing-page routine-admin-page">
    <header className="billing-row billing-header">
      <div><h1 id="routine-templates-heading" tabIndex={-1}>Plantillas de rutinas</h1></div>
      <nav className="billing-actions billing-header-actions" aria-label="Navegación de plantillas">
        <Link className="billing-action" href={id || params.nueva ? "/rutinas/plantillas" : "/rutinas"}>
          {id || params.nueva ? "Volver a Plantillas" : "Volver a Rutinas"}
        </Link>
        <Link className="billing-action" href="/ejercicios">Biblioteca de ejercicios</Link>
        {!id && !params.nueva && <Link className="billing-action billing-primary" href="/rutinas/plantillas?nueva=1">Nueva plantilla</Link>}
      </nav>
    </header>
    {result.error || textResult?.error || (id && !routineReadIsConsistent(selected?.revision, textResult?.data?.revision)) ? <div className="billing-actions"><p role="alert">No pudimos cargar las plantillas.</p><RetryRoutineLoad/></div> : params.nueva ? <NoteEditor id={randomUUID()} initial={{ title: "", content: "", revision: 0 }} template/>
      : id ? selected ? <NoteEditor key={id} id={id} initial={selectedInitial!} template/> : <p>No se encontró la plantilla.</p>
      : <section className="billing-panel">
        {!result.data?.length ? <p>Todavía no hay plantillas.</p> : <ul className="routine-roster">
          {result.data.slice(0, 100).map(row => <li className="billing-row routine-roster-item" key={row.id}>
            <strong>{row.title}</strong>
            <div className="billing-actions">
              <Link className="billing-action" href={`/rutinas/plantillas?id=${row.id}`}>Abrir plantilla</Link>
              <RoutineRemoval listHeading="routine-templates-heading"
                target={{ kind: "template", id: row.id, name: row.title, revision: row.revision }}/>
            </div>
          </li>)}
        </ul>}
        {(page > 0 || (result.data?.length ?? 0) > 100) && <nav className="billing-actions" aria-label="Páginas de plantillas">
          {page > 0 && <Link className="billing-action" href={`/rutinas/plantillas?pagina=${page - 1}`}>Página anterior</Link>}
          {(result.data?.length ?? 0) > 100 && <Link className="billing-action" href={`/rutinas/plantillas?pagina=${page + 1}`}>Más plantillas</Link>}
        </nav>}
      </section>}
    </div>
  </RoutineShell>;
}
