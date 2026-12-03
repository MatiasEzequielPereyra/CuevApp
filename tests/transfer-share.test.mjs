import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://cueva.example.test";

function shareWorker() {
  const handlers = new Map();
  let quote = { owner: "a", period: null, previous: null, cents: "10000", due: "2026-12-02", destination: { version: 1 } };
  runInNewContext(worker, {
    self: { location: { origin }, addEventListener: (name, handler) => handlers.set(name, handler) },
    URL, Request, Response, Blob, File, Date, crypto,
    setTimeout: () => 0,
    fetch: async url => {
      assert.equal(new URL(url).href, origin + "/api/transferencia");
      return quote ? Response.json(quote) : new Response(null, { status: 401 });
    },
  });
  return {
    update: value => { quote = value ? { ...quote, ...value } : null; },
    ingest: async (files, mode = "navigate") => {
      const data = new FormData();
      for (const file of files) data.append("receipt", file);
      const request = new Request(origin + "/comprobante-compartido", { method: "POST", body: data });
      Object.defineProperty(request, "mode", { value: mode });
      let response;
      handlers.get("fetch")({ request, respondWith: promise => { response = promise; } });
      return (await response)?.headers.get("location");
    },
    collect: async (location, path = "/mi-membresia") => {
      let waiting;
      let received;
      handlers.get("message")({
        source: { url: origin + path },
        data: { type: "cueva-receipt", share: new URL(location).hash.split("=")[1] },
        ports: [{ postMessage: result => { received = result; } }],
        waitUntil: promise => { waiting = promise; },
      });
      await waiting;
      return received;
    },
  };
}

const png = new File(["test"], "recibo.png", { type: "image/png" });

test("share retains the draft for one authenticated read from Mi Membresía", async () => {
  const target = shareWorker();
  const location = await target.ingest([png]);
  assert.match(location, /#comprobante=/);
  assert.equal(await target.collect(location, "/cuenta"), undefined);
  assert.equal((await target.collect(location))?.name, "recibo.png");
  assert.equal(await target.collect(location), null);
});

test("changing the account or destination prevents recovery", async () => {
  for (const changed of [{ owner: "b" }, { destination: { version: 2 } }, { cents: "9999" }, null]) {
    const target = shareWorker();
    const location = await target.ingest([png]);
    target.update(changed);
    assert.equal(await target.collect(location), null);
  }
});

test("share handles absent Auth, extra files, unsupported content and size with the manual fallback", async () => {
  const target = shareWorker();
  const unsupported = new File(["test"], "recibo.html", { type: "text/html" });
  const oversize = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "recibo.png", { type: "image/png" });
  const fallback = origin + "/mi-membresia?comprobante=no-disponible";
  assert.equal(await target.ingest([png], "cors"), undefined);
  assert.equal(await target.ingest([png, png]), fallback);
  assert.equal(await target.ingest([unsupported]), fallback);
  assert.equal(await target.ingest([oversize]), fallback);
  target.update(null);
  assert.equal(await target.ingest([png]), fallback);
});
