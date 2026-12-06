"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlanBuilder } from "@/components/routines/plan-builder";
import { routineMentionsKey } from "@/lib/routines/mentions";
import { TextRoutineEditor } from "@/components/routines/text-routine-editor";
import { RoutineInterpreterPanel } from "@/components/routines/routine-interpreter-panel";
import { PlanView } from "@/components/routines/plan-view";
import { RoutineTextPreview } from "@/components/routines/routine-text-preview";
import { planKey, hasExercises, copyPlan } from "@/lib/routines/types";
import type { Note, Publication, Template } from "@/lib/routines/types";
import "./routine-editor.css";
import "@/app/mi-rutina/mi-rutina.css";

type Status = "clean" | "dirty" | "saving" | "saved" | "error" | "conflict";
const same = (a: Note, b: Note) => a.content === b.content && a.title === b.title
  && (a.format ?? "blocks") === (b.format ?? "blocks")
  && (a.text_content ?? "") === (b.text_content ?? "")
  && routineMentionsKey(a.mentions) === routineMentionsKey(b.mentions)
  && planKey(a.plan) === planKey(b.plan);

export function NoteEditor({ id, initial, template = false, templates = [], publication = null, exerciseTrackingModes = [], studentName }: {
  id: string; initial: Note; template?: boolean; templates?: Template[]; publication?: Publication | null;
  exerciseTrackingModes?: { id: string; tracking_mode: "weight" | "time" }[];
  studentName?: string;
}) {
  const router = useRouter();
  const workoutStudentId = template ? undefined : id;
  const normalizedInitial: Note = { ...initial, format: initial.format ?? "blocks", text_content: initial.text_content ?? "", mentions: initial.mentions ?? [] };
  const [local, setLocal] = useState(normalizedInitial);
  const [saved, setSaved] = useState(normalizedInitial);
  const [status, setStatus] = useState<Status>("clean");
  const [message, setMessage] = useState("");
  const [remote, setRemote] = useState<Note | null>(null);
  const [published, setPublished] = useState(publication);
  const [publishing, setPublishing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [selected, setSelected] = useState("");
  const [availableTemplates, setAvailableTemplates] = useState(templates);
  const [interpreterSource, setInterpreterSource] = useState("");
  const [moreTemplates, setMoreTemplates] = useState(templates.length === 200);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const current = useRef(local);
  const busy = useRef(false);
  const saveAttempt = useRef<{ revision: number; snapshot: Note; operation: string } | null>(null);
  const publishAttempt = useRef<{ revision: number; operation: string } | null>(null);
  const deleteAttempt = useRef<{ revision: number; publication: string | null; operation: string } | null>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const deletionConfirmed = useRef(false);
  const deleteTitle = useId();
  const deleteDescription = useId();
  const labels: Record<Status, string> = { clean: "Sin cambios", dirty: "Cambios pendientes de guardar", saving: "Guardando…", saved: "Borrador guardado", error: "Error de guardado", conflict: "Conflicto entre versiones" };
  const unsaved = !same(local, saved);
  const hasUnpublishedChanges = local.content !== (published?.content ?? "")
    || planKey(local.plan) !== planKey(published?.plan)
    || (local.format ?? "blocks") !== (published?.format ?? "blocks")
    || (local.text_content ?? "") !== (published?.text_content ?? "")
    || routineMentionsKey(local.mentions) !== routineMentionsKey(published?.mentions);
  const templatePicker = useRef<HTMLDetailsElement>(null);

  function edit(next: Note) {
    current.current = next;
    setLocal(next);
    setStatus(previous => previous === "conflict" ? previous : busy.current ? "saving" : same(next, saved) ? "clean" : "dirty");
    setMessage("");
  }

  async function save() {
    if (busy.current || deleteDialog.current?.open || status === "conflict" || same(current.current, saved)) return;
    if (template && !current.current.title?.trim()) { setStatus("error"); setMessage("Escribí un título para guardar la plantilla."); return; }
    busy.current = true;
    // Keep the exact snapshot, base revision and operation ID across ambiguous
    // network failures. A retry must replay the same idempotent operation.
    const attempt = saveAttempt.current ?? {
      revision: saved.revision,
      snapshot: { ...current.current },
      operation: crypto.randomUUID(),
    };
    saveAttempt.current = attempt;
    const { snapshot } = attempt;
    setStatus("saving"); setMessage("");
    try {
      const response = await fetch("/api/rutinas", { method: "POST", signal: AbortSignal.timeout(15000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        kind: template ? "template" : "draft", id, revision: attempt.revision, content: snapshot.content, plan: snapshot.plan ?? null, title: snapshot.title, format: snapshot.format ?? "blocks", text_content: snapshot.text_content ?? "", mentions: snapshot.mentions ?? [], operation: attempt.operation,
      }) });
      const result = await response.json();
      if (!response.ok) {
        if (result.conflict || response.status < 500) saveAttempt.current = null;
        setStatus(result.conflict ? "conflict" : "error"); setMessage(result.message); return;
      }
      saveAttempt.current = null;
      const confirmed: Note = {
        content: result.note.block_content ?? snapshot.content,
        plan: result.note.plan, revision: result.note.revision,
        retiredRevision: saved.retiredRevision ?? 0,
        format: result.note.format ?? snapshot.format ?? "blocks",
        text_content: result.note.text_content ?? snapshot.text_content ?? "",
        mentions: result.note.mentions ?? snapshot.mentions ?? [],
        ...(template ? { title: result.note.title } : {}),
      };
      setSaved(confirmed);
      if (template && saved.revision === 0) window.history.replaceState(null, "", `/rutinas/plantillas?id=${id}`);
      setStatus(same(current.current, snapshot) ? "saved" : "dirty");
    } catch { setStatus("error"); setMessage("No recibimos confirmación. Tu borrador se conserva; reintentá o compará la versión guardada."); }
    finally { busy.current = false; }
  }

  // One request at a time. Responses update only the confirmed base, never the
  // local text; edits made in flight are saved subsequently against that base.
  useEffect(() => {
    if (status !== "dirty" || !unsaved || confirmingDelete) return;
    const timer = setTimeout(() => { void save(); }, 650);
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    if (!unsaved && !publishing && status !== "saving" && status !== "conflict") return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const navigate = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor || anchor.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = new URL(anchor.href);
      if (target.pathname === window.location.pathname && target.search === window.location.search) return;
      if (!window.confirm("Hay cambios sin confirmar. ¿Salir de esta página y descartar lo que todavía no se guardó?")) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", navigate, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", navigate, true); };
  }, [unsaved, publishing, status]);

  async function compare() {
    if (busy.current) return;
    busy.current = true;
    try {
      const response = await fetch(`/api/rutinas?id=${id}&kind=${template ? "template" : "draft"}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      const result = await response.json();
      if (!response.ok) { setMessage(result.message); return; }
      if (!template && (result.note.retiredRevision ?? 0) > saved.revision) {
        setRemote(null);
        setStatus("conflict");
        setMessage("Esta rutina fue eliminada. Volvé a Rutinas y abrí el editor para empezar otra.");
        return;
      }
      setRemote(result.note);
    } catch { setMessage("No pudimos consultar la revisión. Tu borrador se conserva."); }
    finally { busy.current = false; }
  }

  async function publish() {
    if (busy.current || unsaved || !["saved", "clean"].includes(status) || !saved.revision || ((saved.format ?? "blocks") === "text" ? !(saved.text_content ?? "").trim() : !saved.content.trim() && !hasExercises(saved.plan))) return;
    busy.current = true; setPublishing(true); setMessage("");
    if (publishAttempt.current?.revision !== saved.revision) publishAttempt.current = { revision: saved.revision, operation: crypto.randomUUID() };
    try {
      const response = await fetch("/api/rutinas", { method: "POST", signal: AbortSignal.timeout(15000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "publish", id, revision: saved.revision, content: saved.content, plan: saved.plan ?? null, format: saved.format ?? "blocks", text_content: saved.text_content ?? "", mentions: saved.mentions ?? [], operation: publishAttempt.current.operation }) });
      const result = await response.json();
      if (!response.ok) { if (result.conflict) setStatus("conflict"); setMessage(result.message); return; }
      setPublished({ ...result.note, content: result.note.block_content ?? saved.content });
      setMessage("Rutina publicada. El alumno ya puede consultarla.");
    } catch { setMessage("No recibimos confirmación de publicación. Reintentá: no se duplicará la versión."); }
    finally { busy.current = false; setPublishing(false); }
  }

  async function retire() {
    if (busy.current || !deleteDialog.current?.open) return;
    busy.current = true;
    setDeleting(true);
    setDeleteError("");
    const publicationId = published?.id ?? null;
    if (deleteAttempt.current?.revision !== saved.revision || deleteAttempt.current.publication !== publicationId) {
      deleteAttempt.current = { revision: saved.revision, publication: publicationId, operation: crypto.randomUUID() };
    }
    try {
      const response = await fetch("/api/rutinas", {
        method: "DELETE", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...deleteAttempt.current }),
      });
      const result = await response.json();
      if (!response.ok || !Number.isInteger(result.revision) || result.revision <= saved.revision) {
        setDeleteError(result.message || "No pudimos confirmar la eliminación. Podés reintentar.");
        return;
      }
      const blank: Note = { content: "", revision: result.revision, retiredRevision: result.revision,
        plan: null, format: "blocks", text_content: "", mentions: [] };
      current.current = blank;
      setLocal(blank);
      setSaved(blank);
      setPublished(null);
      setRemote(null);
      setSelected("");
      saveAttempt.current = null;
      publishAttempt.current = null;
      deleteAttempt.current = null;
      setStatus("clean");
      setMessage("Rutina eliminada. Podés crear una nueva desde este editor.");
      deletionConfirmed.current = true;
      deleteDialog.current.close();
      router.refresh();
    } catch {
      setDeleteError("No pudimos confirmar la eliminación. Tu editor sigue abierto. Podés reintentar.");
    } finally {
      busy.current = false;
      setDeleting(false);
    }
  }

  function applyTemplate() {
    const chosen = availableTemplates.find(item => item.id === selected);
    if (!chosen || publishing || status === "conflict") return;
    if ((local.content || local.plan || (local.text_content ?? "").trim() || (local.mentions?.length ?? 0) > 0) && !window.confirm("¿Reemplazar el contenido del borrador con esta plantilla? La publicación actual se conserva.")) return;
    edit({ ...local, content: chosen.content, plan: chosen.plan ? copyPlan(chosen.plan) : null, format: chosen.format ?? "blocks", text_content: chosen.text_content ?? "", mentions: chosen.mentions ?? [] });
    if (templatePicker.current) {
      templatePicker.current.open = false;
      templatePicker.current.querySelector("summary")?.focus();
    }
  }

  return <section className="routine-editor routine-editor-compact" aria-label={template ? "Editor de plantilla" : "Editor de rutina"}>
    <header className="routine-editor-heading">
      <div>
        <h2 ref={editorHeading} tabIndex={-1}>{template ? "Plantilla de rutina" : "Rutina del alumno"}</h2>
        <span role="status">{labels[status]}</span>
      </div>
      {!template && <div className="billing-actions">
        <button className="routine-primary" type="button" disabled={unsaved || !["clean", "saved"].includes(status) || publishing || !saved.revision || ((saved.format ?? "blocks") === "text" ? !(saved.text_content ?? "").trim() : !saved.content.trim() && !hasExercises(saved.plan)) || !hasUnpublishedChanges} onClick={() => void publish()}>{publishing ? "Publicando…" : "Publicar rutina"}</button>
        {studentName && (published || saved.revision > (saved.retiredRevision ?? 0)) && <button ref={deleteTrigger}
          className="routine-danger" type="button" aria-haspopup="dialog" disabled={publishing || status === "saving"}
          onClick={() => {
            if (busy.current) return;
            setDeleteError("");
            setConfirmingDelete(true);
            deleteDialog.current?.showModal();
            cancelDelete.current?.focus();
          }}>Eliminar rutina</button>}
      </div>}
    </header>
    {studentName && <dialog ref={deleteDialog} className="routine-delete-dialog" aria-labelledby={deleteTitle}
      aria-describedby={deleteDescription} onCancel={event => { if (busy.current) event.preventDefault(); }}
      onClose={() => {
        setConfirmingDelete(false);
        if (deletionConfirmed.current) editorHeading.current?.focus();
        else deleteTrigger.current?.focus();
        deletionConfirmed.current = false;
      }}>
      <h2 id={deleteTitle}>Eliminar rutina de {studentName}</h2>
      <p id={deleteDescription}>Se eliminará el borrador. {published && "La versión publicada dejará de estar disponible en Mi rutina."}</p>
      {deleteError && <p role="alert">{deleteError}</p>}
      <div className="billing-actions">
        <button ref={cancelDelete} className="billing-action" type="button" disabled={deleting}
          onClick={() => deleteDialog.current?.close()}>Cancelar</button>
        <button className="routine-danger" type="button" disabled={deleting} onClick={() => void retire()}>
          {deleting ? "Eliminando…" : "Eliminar rutina"}
        </button>
      </div>
    </dialog>}
    {!template && <>
      <p className="routine-publication-state" role="status">{published
        ? hasUnpublishedChanges ? "Cambios sin publicar. El alumno sigue viendo la versión anterior." : "Rutina publicada."
        : "Todavía no hay una rutina publicada."}</p>
      <div className="routine-quick-actions">
        <details className="routine-preview">
          <summary className="billing-action">Vista previa del borrador</summary>
          {(local.format ?? "blocks") === "text"
            ? <RoutineTextPreview value={local.text_content ?? ""} mentions={local.mentions ?? []} exerciseTrackingModes={exerciseTrackingModes} {...(workoutStudentId ? { studentId: workoutStudentId } : {})} />
            : <><PlanView plan={local.plan} {...(workoutStudentId ? { studentId: workoutStudentId } : {})} />{local.content && <pre>{local.content}</pre>}</>}
          {!local.plan && !local.content && !(local.format === "text" && (local.text_content ?? "").trim()) && <p>Agregá ejercicios u observaciones para verlos acá.</p>}
        </details>
        {published && <details className="routine-preview">
          <summary className="billing-action">Última rutina publicada</summary>
          <p>Publicada el {new Date(published.published_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}</p>
          {(published.format ?? "blocks") === "text"
            ? <RoutineTextPreview value={published.text_content ?? ""} mentions={published.mentions ?? []} exerciseTrackingModes={exerciseTrackingModes} {...(workoutStudentId ? { studentId: workoutStudentId } : {})} />
            : <><PlanView plan={published.plan} {...(workoutStudentId ? { studentId: workoutStudentId } : {})} />{published.content && <pre>{published.content}</pre>}</>}
        </details>}
        <details className="routine-template-picker" ref={templatePicker}>
          <summary className="billing-action">Usar plantilla</summary>
          {availableTemplates.length ? <><label htmlFor="routine-template">Plantilla</label><select id="routine-template" value={selected} onChange={event => setSelected(event.target.value)}><option value="">Elegí una plantilla</option>{availableTemplates.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select><button type="button" disabled={!selected || publishing || status === "conflict"} onClick={applyTemplate}>Copiar al borrador</button></> : <p>Todavía no hay plantillas.</p>}{moreTemplates && <button type="button" disabled={loadingTemplates} onClick={async () => {
  setLoadingTemplates(true);
  try {
    const response = await fetch(`/api/rutinas?templates=1&offset=${availableTemplates.length}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!response.ok) { setMessage(result.message); return; }
    setAvailableTemplates(previous => [...new Map([...previous, ...result.templates].map((t: Template) => [t.id, t])).values()]); setMoreTemplates(result.more);
  } catch { setMessage("No pudimos cargar más plantillas. Tu borrador se conserva."); } finally { setLoadingTemplates(false); }
}}>Mostrar más plantillas</button>}<a className="billing-action" href="/rutinas/plantillas">Gestionar plantillas</a>
        </details>
      </div>
    </>}
    {message && <p role={status === "error" || status === "conflict" ? "alert" : "status"}>{message}</p>}
    <div className="routine-actions routine-save-actions">
      <button type="button" disabled={!unsaved || status === "saving" || status === "conflict" || publishing} onClick={() => void save()}>{status === "error" ? "Reintentar guardado" : "Guardar ahora"}</button>
      {(status === "error" || status === "conflict") && <button type="button" onClick={() => void compare()}>Comparar versión guardada</button>}
    </div>
    {remote && <section className="routine-conflict"><h3>Versión guardada en el servidor</h3>{template && <p>{remote.title}</p>}{(remote.format ?? "blocks") === "text"
        ? <RoutineTextPreview value={remote.text_content ?? ""} mentions={remote.mentions ?? []} exerciseTrackingModes={exerciseTrackingModes} {...(workoutStudentId ? { studentId: workoutStudentId } : {})} />
        : <><PlanView plan={remote.plan} {...(workoutStudentId ? { studentId: workoutStudentId } : {})}/><pre>{remote.content || "Sin observaciones"}</pre></>}<p>Tu borrador sigue arriba. Compará y combiná manualmente antes de elegir.</p><div className="routine-actions"><button type="button" onClick={() => { setSaved(remote); setRemote(null); setStatus(same(local, remote) ? "saved" : "dirty"); setMessage("Se guardará tu borrador sobre la revisión que acabás de comparar."); }}>Guardar mi borrador sobre esta revisión</button><button type="button" onClick={() => { if (!window.confirm("¿Descartar tu borrador local y usar la versión guardada?")) return; current.current = remote; setLocal(remote); setSaved(remote); setRemote(null); setStatus("clean"); setMessage(""); }}>Usar versión del servidor</button></div></section>}
    {template && <label>Título de la plantilla<input maxLength={100} value={local.title ?? ""} disabled={publishing} onChange={event => edit({ ...local, title: event.target.value })} /></label>}
    <div className="routine-format-tabs" role="group" aria-label="Formato de rutina">
      <button type="button" aria-pressed={(local.format ?? "blocks") === "blocks"} disabled={publishing}
        onClick={() => edit({ ...local, format: "blocks" })}>Por bloques</button>
      <button type="button" aria-pressed={local.format === "text"} disabled={publishing}
        onClick={() => edit({ ...local, format: "text" })}>Texto libre</button>
    </div>
    {(local.format ?? "blocks") === "text"
      ? <>
          <TextRoutineEditor value={local.text_content ?? ""} mentions={local.mentions ?? []} disabled={publishing}
            onChange={(text_content, mentions) => edit({ ...local, text_content, mentions })} />
          <RoutineInterpreterPanel
            format="text"
            source={local.text_content ?? ""}
            mentions={local.mentions ?? []}
            disabled={publishing || status === "conflict"}
            onApplyText={(text_content, mentions) => edit({ ...local, text_content, mentions })}
            onApplyBlocks={() => undefined}
          />
        </>
      : <>
          <RoutineInterpreterPanel
            format="blocks"
            source={interpreterSource}
            onSourceChange={setInterpreterSource}
            disabled={publishing || status === "conflict"}
            onApplyText={() => undefined}
            onApplyBlocks={(plan, preservedNotes) => {
              const additions = preservedNotes.filter(note => note.trim() && !local.content.includes(note));
              const content = additions.length
                ? `${local.content}${local.content && !local.content.endsWith("\n") ? "\n" : ""}${additions.join("\n")}`
                : local.content;
              edit({ ...local, plan, content });
            }}
          />
          <PlanBuilder plan={local.plan ?? null} disabled={publishing} onChange={plan => edit({ ...local, plan })} />
    <details className="routine-notes" open={!local.plan && !!local.content}>
      <summary>{template ? "Observaciones de la plantilla" : "Observaciones de la rutina"}</summary>
      <textarea aria-label={template ? "Observaciones de la plantilla" : "Observaciones de la rutina"} id="routine-text" maxLength={40000} rows={6} value={local.content} disabled={publishing} onChange={event => edit({ ...local, content: event.target.value })} placeholder="Indicaciones generales, descansos o notas complementarias…" aria-describedby="routine-help"/>
      <p id="routine-help">Las observaciones anteriores y sus saltos de línea se conservan.</p>
    </details></>}
    <noscript>El autoguardado requiere JavaScript. No se realizarán cambios desde esta página.</noscript>
  </section>;
}
