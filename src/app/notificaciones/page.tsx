import { countUnreadNotices } from "@/lib/notifications/unread-count";
import Link from "next/link";
import { StudentPageHeading, StudentShell } from "@/components/routines/student-shell";
import { NotificationInbox, type NotificationInboxItem } from "@/components/notifications/notification-inbox";
import { PushNotificationSettings } from "@/components/notifications/push-notification-settings";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { inboxWindow } from "@/lib/notifications/inbox-window";

export const dynamic = "force-dynamic";

export default async function NotificationsPage(props: {
  searchParams: Promise<{ pagina?: string | string[] }>;
}) {
  if (!productConfig()) return <main className="shell"><h1>Acceso no disponible</h1></main>;
  const client = await userClient(true);
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) return <main className="shell"><h1>Ingresá para continuar</h1><Link href="/ingresar">Ingresar</Link></main>;
  const profile = await client.from("cueva_profiles").select("role").maybeSingle();
  if (profile.error || profile.data?.role !== "alumno") {
    return <main className="shell"><h1>Acceso restringido</h1><Link href="/cuenta">Mi cuenta</Link></main>;
  }
  const { page, from, to, size } = inboxWindow((await props.searchParams).pagina);
  const [inboxResult, unread] = await Promise.all([
    client.from("cueva_notification_inbox").select("id,title,body,created_at,read_at")
      .order("created_at", { ascending: false }).order("id", { ascending: false })
      .range(from, to),
    countUnreadNotices(client),
  ]);
  const dateFormatter = new Intl.DateTimeFormat("es-AR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Argentina/Buenos_Aires",
  });
  const inboxItems: NotificationInboxItem[] | null = inboxResult.error ? null : (inboxResult.data ?? []).slice(0, size).map(item => ({
    ...item,
    created_at_label: dateFormatter.format(new Date(item.created_at)),
  }));

  return <StudentShell active="notificaciones" unread={unread}>
    <StudentPageHeading title="Notificaciones"><p>Recordatorios y novedades de tu cuenta.</p></StudentPageHeading>
    <div className="student-notifications">
      <NotificationInbox items={inboxItems} unread={unread} />
      {inboxItems && (page > 1 || (inboxResult.data?.length ?? 0) > size) && (
        <nav aria-label="Páginas de avisos" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          {page > 1 && <Link href={`/notificaciones?pagina=${page - 1}`}>Más recientes</Link>}
          <span>Página {page}</span>
          {(inboxResult.data?.length ?? 0) > size && <Link href={`/notificaciones?pagina=${page + 1}`}>Más antiguos</Link>}
        </nav>
      )}
      <PushNotificationSettings />
    </div>
  </StudentShell>;
}
