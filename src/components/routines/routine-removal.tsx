"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Target = { id: string; revision: number; name: string } & (
  { kind: "routine"; publication: string | null } | { kind: "template" }
);

export function RoutineRemoval({ target, disabled, beforeOpen, onClose, onRemoved, listHeading }: {
  target: Target;
  disabled?: boolean;
  beforeOpen?: () => boolean;
  onClose?: () => void;
  onRemoved?: (revision: number) => void;
  listHeading?: string;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const attempt = useRef<{ key: string; operation: string } | null>(null);
  const pending = useRef(false);
  const confirmed = useRef<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState("");
  const title = useId();
  const description = useId();
  const template = target.kind === "template";
  const label = template ? "Eliminar plantilla" : "Eliminar rutina";
  const publication = target.kind === "routine" ? target.publication : null;

  async function remove() {
    if (pending.current || !dialog.current?.open) return;
    pending.current = true;
    setDeleting(true);
    setError("");
    const key = `${target.kind}:${target.id}:${target.revision}:${publication}`;
    if (attempt.current?.key !== key) attempt.current = { key, operation: crypto.randomUUID() };
    const fallback = "No pudimos confirmar la eliminación. Podés reintentar.";
    try {
      const response = await fetch("/api/rutinas", {
        method: "DELETE", signal: AbortSignal.timeout(15000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: target.kind, id: target.id, revision: target.revision, publication, operation: attempt.current.operation }),
      });
      const result = await response.json();
      if (!response.ok || !Number.isInteger(result.revision) || result.revision <= target.revision) {
        setError(typeof result.message === "string" ? result.message : fallback);
        return;
      }
      confirmed.current = result.revision;
      dialog.current.close();
    } catch { setError(fallback); }
    finally { pending.current = false; setDeleting(false); }
  }

  return <>
    <button ref={trigger} className="billing-action routine-danger" type="button" aria-haspopup="dialog"
      disabled={disabled || removed} onClick={() => {
        if (!dialog.current || (beforeOpen && !beforeOpen())) return;
        confirmed.current = null;
        setError("");
        dialog.current.showModal();
        cancel.current?.focus();
      }}>{label}</button>
    <dialog ref={dialog} className="routine-delete-dialog" aria-labelledby={title} aria-describedby={description}
      onCancel={event => { if (pending.current) event.preventDefault(); }} onClose={() => {
        onClose?.();
        if (confirmed.current === null) { trigger.current?.focus(); return; }
        if (onRemoved) { onRemoved(confirmed.current); return; }
        setRemoved(true);
        if (listHeading) document.getElementById(listHeading)?.focus();
        router.refresh();
      }}>
      <h2 id={title}>{template ? `${label}: ${target.name}` : `${label} de ${target.name}`}</h2>
      <p id={description}>{template ? "La plantilla dejará de estar disponible. Las rutinas creadas a partir de ella se conservan."
        : <>Se eliminará el borrador. {publication && "La versión publicada dejará de estar disponible en Mi rutina."}</>}</p>
      {error && <p role="alert">{error}</p>}
      <div className="billing-actions">
        <button ref={cancel} className="billing-action" type="button" disabled={deleting} onClick={() => dialog.current?.close()}>Cancelar</button>
        <button className="billing-action routine-danger" type="button" disabled={deleting} onClick={() => void remove()}>
          {deleting ? "Eliminando…" : label}
        </button>
      </div>
    </dialog>
  </>;
}

export function RetryRoutineLoad() {
  const router = useRouter();
  return <button className="billing-action" type="button" onClick={() => router.refresh()}>Reintentar</button>;
}
