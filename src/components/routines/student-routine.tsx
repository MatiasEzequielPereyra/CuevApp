import Link from "next/link";
import { routineReadIsConsistent } from "@/lib/routines/request";
import { studentAdmin } from "@/lib/students/server";
import { uuid, type Note, type Publication, type Template } from "@/lib/routines/types";
import { NoteEditor } from "@/components/routines/note-editor";
import { RoutineShell } from "@/components/routines/routine-shell";
import { readRoutineStates } from "@/lib/routines/active";
import { RetryRoutineLoad } from "@/components/routines/routine-removal";
export async function StudentRoutine({ id }: { id: string }) {
  const client = await studentAdmin();
  if (!client || !uuid.test(id)) return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Mi cuenta</Link></main>;
  const [{ data: { user } }, student, draft, publication, templates, draftText, publicationText, templateTexts, exerciseModes, active] = await Promise.all([
    client.auth.getUser(), client.from("cueva_students").select("first_name,last_name").eq("id",id).maybeSingle(),
    client.from("cueva_routine_drafts").select("content,revision,plan").eq("student_id",id).maybeSingle(),
    client.from("cueva_routine_publications").select("id,content,plan,draft_revision,published_at").eq("student_id",id).order("draft_revision",{ascending:false}).limit(1).maybeSingle(),
    client.from("cueva_routine_templates").select("id,title,content,revision,plan").order("title").order("id").limit(200),
    client.from("cueva_routine_text_drafts").select("format,text_content,block_content,mentions,revision").eq("kind","draft").eq("owner_id",id).maybeSingle(),
    client.from("cueva_routine_text_publications").select("publication_id,format,text_content,block_content,mentions").eq("student_id",id),
    client.from("cueva_routine_text_drafts").select("owner_id,format,text_content,block_content,mentions,revision").eq("kind","template"),
    client.from("cueva_exercises").select("id,tracking_mode"),
    readRoutineStates(client, [id]),
  ]);
  const state = active.data[0];
  const visiblePublication = !active.supported || state?.publication_id ? publication.data : null;
  const draftInitial = draft.data ? {
    ...draft.data,
    content: draftText.data?.block_content ?? draft.data.content,
    format: draftText.data?.format ?? "blocks",
    text_content: draftText.data?.text_content ?? "",
    mentions: draftText.data?.mentions ?? [],
    retiredRevision: state?.retired_revision ?? 0,
  } : { content: "", revision: 0, format: "blocks" as const, text_content: "", mentions: [] };
  const visibleText = publicationText.data?.find(item => item.publication_id === visiblePublication?.id);
  const publicationInitial = visiblePublication ? {
    ...visiblePublication,
    content: visibleText?.block_content ?? visiblePublication.content,
    format: visibleText?.format ?? "blocks",
    text_content: visibleText?.text_content ?? "",
    mentions: visibleText?.mentions ?? [],
  } : null;
  const templateMap = new Map((templateTexts.data ?? []).map(item => [item.owner_id, item]));
  const templateInitial = (templates.data ?? []).map(item => {
    const text = templateMap.get(item.id);
    return { ...item, content: text?.block_content ?? item.content, format: text?.format ?? "blocks", text_content: text?.text_content ?? "", mentions: text?.mentions ?? [] };
  });
  const inconsistent = !routineReadIsConsistent(draft.data?.revision, draftText.data?.revision)
    || (templates.data ?? []).some(item => !routineReadIsConsistent(item.revision, templateMap.get(item.id)?.revision))
    || (visiblePublication && !visibleText)
    || (state && (state.draft_revision !== (draft.data?.revision ?? 0)
      || (state.publication_id !== null && state.publication_id !== visiblePublication?.id)));
  const studentName = student.data ? `${student.data.first_name} ${student.data.last_name}` : "";
  return <RoutineShell email={user?.email ?? "Cuenta de CUEVA"}>
    <div className="billing-page routine-admin-page">
      <header className="billing-row billing-header">
        <div><h1>{studentName ? `Rutina de ${studentName}` : "Rutina del alumno"}</h1></div>
        <nav className="billing-actions billing-header-actions" aria-label="Navegación de la rutina">
          <Link className="billing-action" href="/rutinas">Volver a Rutinas</Link>
          <Link className="billing-action" href={`/alumnos?id=${id}`}>Ficha del alumno</Link>
          <Link className="billing-action" href="/rutinas/plantillas">Plantillas</Link>
        </nav>
      </header>
      {inconsistent || (active.supported && active.error) || student.error || draft.error || publication.error || templates.error || draftText.error || publicationText.error || templateTexts.error || exerciseModes.error
        ? <div className="billing-actions"><p role="alert">No pudimos cargar la rutina.</p><RetryRoutineLoad/></div>
        : !student.data ? <p>No se encontró la ficha.</p>
          : <NoteEditor key={id} id={id} initial={draftInitial as Note} publication={publicationInitial as Publication | null}
            templates={templateInitial as Template[]} {...(state ? { studentName } : {})}
            exerciseTrackingModes={(exerciseModes.data ?? []).map(item => ({ id: item.id, tracking_mode: item.tracking_mode }))}/>}
    </div>
  </RoutineShell>;
}
