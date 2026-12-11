"use client";

import { useState, useTransition } from "react";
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

export function NotificationInbox({ items, unread }: { items: NotificationInboxItem[] | null; unread: number | null }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  async function markRead(id: string) {
    setBusyId(id);
    setMessage("");
    try {
      const response = await fetch("/api/notifications/inbox", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(result?.message ?? "No pudimos marcar el aviso como leído.");
      }
      startTransition(() => router.refresh());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No pudimos actualizar el aviso.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="notification-inbox-title">
      <div className={styles.heading}>
        <h2 id="notification-inbox-title">Avisos internos</h2>
        {items && items.length > 0 && unread !== null && <span className={styles.count}>{unread} sin leer</span>}
      </div>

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
                  <button type="button" onClick={() => void markRead(item.id)} disabled={busyId !== null || refreshing}>
                    {busyId === item.id ? "Actualizando…" : "Marcar como leído"}
                  </button>
                )}
                {item.read_at && <span className={styles.readLabel}>Leído</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {message && <p className={styles.message} role="status">{message}</p>}
    </section>
  );
}
