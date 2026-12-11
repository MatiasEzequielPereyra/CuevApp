"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import styles from "./notification-inbox.module.css";

export type NotificationInboxItem = {
  id: string;
  title: string;
  body: string;
  created_at: string;
  created_at_label: string;
  read_at: string | null;
};

export function NotificationInbox({ items, unread, owner }: { items: NotificationInboxItem[] | null; unread: number | null; owner: string }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; bulk: boolean } | null>(null);
  const inFlight = useRef(false);
  const through = items?.[0]?.created_at;
  const busy = busyId !== null || refreshing;

  async function markRead(update: { id: string } | { through: string; owner: string }) {
    if (inFlight.current || refreshing) return;
    inFlight.current = true;
    setBusyId("id" in update ? update.id : "all");
    setError(null);
    try {
      const response = await fetch("/api/notifications/inbox", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(result?.message ?? "No pudimos actualizar los avisos.");
      }
      startTransition(() => router.refresh());
    } catch (failure) {
      setError({
        text: failure instanceof Error ? failure.message : "No pudimos actualizar los avisos.",
        bulk: "through" in update,
      });
    } finally {
      inFlight.current = false;
      setBusyId(null);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="notification-inbox-title">
      <div className={styles.heading}>
        <h2 id="notification-inbox-title">Avisos internos</h2>
        {items && items.length > 0 && unread !== null && <span className={styles.count}>{unread} sin leer</span>}
      </div>
      {through && unread !== null && <div className={styles.toolbar}>
        <button type="button" disabled={busy || unread === 0} aria-busy={busyId === "all"}
          onClick={() => void markRead({ through, owner })}>
          {busyId === "all" ? "Marcando todos…" : "Marcar todos como leídos"}
        </button>
        {error?.bulk && <p className={styles.message} role="status">{error.text}</p>}
      </div>}

      {items === null ? (
        <p className={styles.empty} role="status">No pudimos cargar tus avisos. Intentá nuevamente más tarde.</p>
      ) : items.length === 0 ? (
        <p className={styles.empty}>Todavía no tenés avisos internos.</p>
      ) : (
        <ul className={styles.list}>
          {items.map(item => (
            <li className={item.read_at ? undefined : styles.unread} key={item.id}>
              <div className={styles.itemHeading}>
                <h3>{item.title}</h3>
                {!item.read_at && <span className={styles.newLabel}>Nuevo</span>}
              </div>
              <p className={styles.body}>{item.body}</p>
              <div className={styles.footer}>
                <time dateTime={item.created_at}>{item.created_at_label}</time>
                {!item.read_at && (
                  <button type="button" onClick={() => void markRead({ id: item.id })} disabled={busy}>
                    {busyId === item.id ? "Actualizando…" : "Marcar como leído"}
                  </button>
                )}
                {item.read_at && <span className={styles.readLabel}>Leído</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && !error.bulk && <p className={styles.message} role="status">{error.text}</p>}
    </section>
  );
}
