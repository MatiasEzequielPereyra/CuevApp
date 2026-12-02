/* CUEVA push service worker. Notification content is plain text only. */
self.addEventListener("push", event => {
  let payload = {};
  try {
    if (event.data) payload = event.data.json();
  } catch {
    payload = {};
  }

  const title = typeof payload.title === "string" && payload.title.trim()
    ? Array.from(payload.title.trim()).slice(0, 120).join("")
    : "CUEVA";
  const body = typeof payload.body === "string" ? Array.from(payload.body).slice(0, 500).join("") : "";
  const tag = typeof payload.tag === "string" ? payload.tag.slice(0, 128) : "cueva-notification";

  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    icon: "/brand/cueva-symbol.svg",
    badge: "/brand/cueva-symbol.svg",
    data: { destination: safeDestination(payload.destination) },
    renotify: false,
  }));
});

function safeDestination(path) {
  return path === "/mi-rutina" || path === "/notificaciones" ? path : "/mi-membresia";
}

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const destination = new URL(safeDestination(event.notification.data?.destination), self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async clients => {
    for (const client of clients) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      if ("focus" in client) {
        await client.navigate(destination);
        return client.focus();
      }
    }
    return self.clients.openWindow(destination);
  }));
});

// Retain at most one shared file in memory. The normal upload is a separate,
// authenticated action from the preview screen.
let sharedReceipt;
let receivingReceipt = false;
const sharePath = "/comprobante-compartido";
const maxSharedReceipt = 10 * 1024 * 1024;
const shareLifetime = 2 * 60 * 1000;

async function receiptQuote() {
  const response = await fetch(new URL("/api/transferencia", self.location.origin), {
    credentials: "same-origin", cache: "no-store",
  });
  if (!response.ok) return null;
  const value = await response.json();
  return JSON.stringify([value.owner, value.period, value.previous, value.cents, value.due, value.destination.version]);
}

async function receiveReceipt(request) {
  const fallback = "/mi-membresia?comprobante=no-disponible";
  if (receivingReceipt) return fallback;
  receivingReceipt = true;
  try {
    const contentType = request.headers.get("content-type") ?? "";
    const origin = request.headers.get("origin");
    if (origin && origin !== self.location.origin && origin !== "null") return fallback;
    if (!request.body || !/^multipart\/form-data;\s*boundary=/i.test(contentType)) return fallback;
    const fingerprint = await receiptQuote();
    if (!fingerprint) return fallback;
    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxSharedReceipt + 65536) {
          await reader.cancel();
          return fallback;
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const form = await new Response(new Blob(chunks), { headers: { "Content-Type": contentType } }).formData();
    const files = form.getAll("receipt");
    const file = files[0];
    if (files.length !== 1 || !(file instanceof File) || !file.size || file.size > maxSharedReceipt
      || !/\.(?:jpe?g|png|pdf)$/i.test(file.name)
      || !["image/jpeg", "image/png", "application/pdf"].includes(file.type)) return fallback;
    const id = crypto.randomUUID();
    sharedReceipt = { file, fingerprint, id, expires: Date.now() + shareLifetime };
    setTimeout(() => { if (sharedReceipt?.id === id) sharedReceipt = undefined; }, shareLifetime);
    return "/mi-membresia#comprobante=" + id;
  } catch {
    return fallback;
  } finally {
    receivingReceipt = false;
  }
}

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname !== sharePath
    || event.request.method !== "POST" || event.request.mode !== "navigate") return;
  event.respondWith(receiveReceipt(event.request).then(path => Response.redirect(new URL(path, self.location.origin), 303)));
});

self.addEventListener("message", event => {
  const port = event.ports[0];
  if (event.data?.type !== "cueva-receipt" || !port || !event.source?.url) return;
  const source = new URL(event.source.url);
  if (source.origin !== self.location.origin || source.pathname !== "/mi-membresia") return;
  event.waitUntil((async () => {
    try {
      const draft = sharedReceipt;
      if (!draft || draft.id !== event.data.share || draft.expires <= Date.now() || draft.fingerprint !== await receiptQuote()
        || sharedReceipt !== draft) {
        port.postMessage(null);
        return;
      }
      sharedReceipt = undefined;
      port.postMessage(draft.file);
    } catch { port.postMessage(null); }
  })());
});
