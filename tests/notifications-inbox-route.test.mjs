import assert from "node:assert/strict";
import test from "node:test";
import { createNotificationInboxHandlers } from "../src/lib/notifications/inbox-route-handlers.ts";

const origin = "https://cueva.example";
const notificationId = "be000000-0000-4000-8000-000000000001";
const owner = "be000000-0000-4000-8000-000000000002";
const through = "2026-12-11T12:00:00.123456+00:00";

function makeHarness(options = {}) {
  const state = {
    student: options.student === false ? null : { userId: owner },
    marked: null,
    markResult: options.markResult ?? "updated",
    authCalls: 0,
  };
  const handlers = createNotificationInboxHandlers({
    sameOrigin: request => request.headers.get("origin") === origin,
    requireStudent: async () => {
      state.authCalls += 1;
      return state.student;
    },
    markRead: async (student, id) => {
      state.marked = { userId: student.userId, id };
      return state.markResult;
    },
    markAllRead: async (student, through) => {
      state.marked = { userId: student.userId, through };
      return state.markResult;
    },
  });
  return { handlers, state };
}

function request(body, requestOrigin = origin, declaredLength) {
  const payload = JSON.stringify(body);
  return new Request(origin + "/api/notifications/inbox", {
    method: "PATCH",
    headers: {
      origin: requestOrigin,
      "content-type": "application/json",
      "content-length": declaredLength ?? String(Buffer.byteLength(payload)),
    },
    body: payload,
  });
}

test("rechaza un origen externo antes de consultar la sesión", async () => {
  const { handlers, state } = makeHarness();
  const response = await handlers.PATCH(request({ id: notificationId }, "https://attacker.example"));
  assert.equal(response.status, 403);
  assert.equal(state.authCalls, 0);
});

test("rechaza identificadores inválidos", async () => {
  const { handlers, state } = makeHarness();
  assert.equal((await handlers.PATCH(request({ id: "not-a-uuid" }))).status, 400);
  assert.equal(state.authCalls, 0);
});

test("rechaza cuerpos mayores al límite permitido", async () => {
  const { handlers, state } = makeHarness();
  assert.equal((await handlers.PATCH(request({ id: notificationId, extra: "x".repeat(300) }))).status, 400);
  assert.equal(state.authCalls, 0);
});

test("rechaza longitudes declaradas malformadas y limita el cuerpo real", async () => {
  const { handlers, state } = makeHarness();
  for (const length of ["4.4", "-1", "44, 44", "\\ddd"]) {
    assert.equal((await handlers.PATCH(request({ id: notificationId }, origin, length))).status, 400);
  }
  assert.equal((await handlers.PATCH(request({ id: notificationId, extra: "x".repeat(300) }, origin, "44"))).status, 400);
  assert.equal(state.authCalls, 0);
});

test("requiere un alumno autenticado", async () => {
  const { handlers, state } = makeHarness({ student: false });
  assert.equal((await handlers.PATCH(request({ id: notificationId }))).status, 403);
  assert.equal(state.marked, null);
});

test("marca como leído el identificador solicitado dentro del contexto autenticado", async () => {
  const { handlers, state } = makeHarness();
  const response = await handlers.PATCH(request({ id: notificationId }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.read, true);
  assert.equal(typeof result.readAt, "string");
  assert.deepEqual(state.marked, { userId: owner, id: notificationId });
});

test("marca hasta el corte exacto y conserva los microsegundos de Postgres", async () => {
  const { handlers, state } = makeHarness();
  const response = await handlers.PATCH(request({ through, owner }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { read: true });
  assert.deepEqual(state.marked, { userId: owner, through });
});

test("rechaza lote ambiguo, corte inválido y sesión cambiada", async () => {
  const { handlers, state } = makeHarness();
  for (const body of [{ through }, { through: "now", owner }, { through, owner, id: notificationId }]) {
    assert.equal((await handlers.PATCH(request(body))).status, 400);
  }
  assert.equal(state.authCalls, 0);
  assert.equal((await handlers.PATCH(request({ through, owner: notificationId }))).status, 409);
  assert.equal(state.marked, null);
});

test("marca masiva respeta origen, sesión y error de escritura", async () => {
  const unauthenticated = makeHarness({ student: false });
  assert.equal((await unauthenticated.handlers.PATCH(request({ through, owner }))).status, 403);
  assert.equal(unauthenticated.state.marked, null);
  const failed = makeHarness({ markResult: "error" });
  assert.equal((await failed.handlers.PATCH(request({ through, owner }, "https://otro.example"))).status, 403);
  assert.equal(failed.state.authCalls, 0);
  assert.equal((await failed.handlers.PATCH(request({ through, owner }))).status, 503);
});

test("no revela avisos ajenos o inexistentes", async () => {
  const { handlers } = makeHarness({ markResult: "not_found" });
  assert.equal((await handlers.PATCH(request({ id: notificationId }))).status, 404);
});

test("mantiene los errores de base de datos como respuesta genérica", async () => {
  const { handlers } = makeHarness({ markResult: "error" });
  const response = await handlers.PATCH(request({ id: notificationId }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { message: "No pudimos actualizar el aviso." });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});
