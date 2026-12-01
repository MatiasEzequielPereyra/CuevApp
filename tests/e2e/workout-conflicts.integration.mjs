// Disposable stack only. No production accounts, JWTs or request bodies are logged.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const { API_URL, DB_URL, CUEVA_PRODUCT_ORIGIN: origin, CUEVA_SERVICE_KEY } = process.env;
assert.equal(process.env.CUEVA_PRODUCT_AUTH_LOCAL, "1");
for (const url of [API_URL, DB_URL, origin]) assert.equal(new URL(url).hostname, "127.0.0.1");
const db = new pg.Client({ connectionString: DB_URL });
const auth = createClient(API_URL, CUEVA_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const countTransactions = process.env.CUEVA_WORKOUT_COUNT_TRANSACTIONS === "1";
const exercise = randomUUID(), publication = randomUUID(), target = randomUUID(), entry = randomUUID();
let phase = "setup";

async function account(role) {
  const email = `workout-${randomUUID()}@example.test`;
  const password = `Local!9-${randomUUID()}`;
  const created = await auth.auth.admin.createUser({ email, password, email_confirm: true });
  assert.ok(!created.error && created.data.user, "Auth created a synthetic account");
  const id = created.data.user.id;
  await db.query("insert into public.cueva_profiles(user_id,role) values($1,$2)", [id, role]);
  await db.query("insert into cueva_private.access_state(user_id,ready,session_not_before) values($1,true,now()-interval '1 minute')", [id]);
  const student = role === "alumno" ? randomUUID() : null;
  if (student) {
    await db.query("insert into public.cueva_students(id,first_name,last_name,email,joined_on) values($1,'Prueba','Entrenamientos',$2,current_date)", [student, email]);
    await db.query(`insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
      values($1,$2,$3,'sent',$4,$3)`, [student, email, id, randomUUID()]);
  }
  const response = await fetch(`${origin}/api/acceso/ingresar`, {
    method: "POST", headers: { origin }, body: new URLSearchParams({ email, password }), redirect: "manual",
  });
  assert.equal(response.status, 303, "real login");
  const cookie = response.headers.getSetCookie().filter(item => item.startsWith("sb-")).map(item => item.split(";")[0]).join("; ");
  assert.ok(cookie, "login set Auth cookies");
  return { id, student, cookie };
}

async function api(actor, method, body, status, query = "") {
  const response = await fetch(`${origin}/api/entrenamientos${query}`, {
    method, redirect: "manual", signal: AbortSignal.timeout(8_000),
    headers: { origin, ...(actor && { cookie: actor.cookie }), ...(body && { "content-type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal(response.status, status);
  return response.json();
}

async function snapshot() {
  const { rows: [row] } = await db.query(`select
    (select to_jsonb(e) from public.cueva_workout_entries e where id=$1) as entry,
    (select coalesce(jsonb_agg(to_jsonb(s) order by set_number),'[]') from public.cueva_workout_sets s where entry_id=$1) as sets,
    (select coalesce(jsonb_agg(to_jsonb(a) order by id),'[]') from public.cueva_workout_admin_audit a where entry_id=$1) as audit`, [entry]);
  return row;
}

async function attempts() {
  // A local PostgREST db-pre-request hook increments this sequence. nextval
  // survives a rolled-back RPC and exposes any transaction retry.
  if (!countTransactions) return null;
  const { rows: [row] } = await db.query("select case when is_called then last_value else 0 end as value from cueva_private.workout_test_attempts");
  return Number(row.value);
}

async function conflict(label, actor, method, body, expectedMessage) {
  phase = label;
  const before = await snapshot();
  const count = await attempts();
  const started = performance.now();
  const response = await api(actor, method, body, 409);
  const elapsed = Math.round(performance.now() - started);
  assert.match(response.message, expectedMessage);
  if (count !== null) assert.equal(await attempts() - count, 1, "exactly one PostgREST transaction");
  assert.deepEqual(await snapshot(), before, "record, series and audit intact");
  console.log(`PASS ${label}: HTTP 409 in ${elapsed} ms${count === null ? "" : ", one PostgREST transaction"}. State unchanged.`);
}

try {
  await db.connect();
  const admin = await account("admin");
  const owner = await account("alumno");
  const other = await account("alumno");
  await db.query("insert into public.cueva_exercises(id,name,revision,active,updated_by) values($1,$2,1,true,$3)", [exercise, `Prueba ${exercise}`, admin.id]);
  const plan = { version: 2, days: [{ id: randomUUID(), name: "Día", blocks: [{
    id: randomUUID(), name: "Bloque", rounds: 3, exercises: [{
      id: target, exercise_id: exercise, name: "Ejercicio", note: "", mode: "weight", reps: "8", weight_kg: 40,
    }],
  }] }] };
  await db.query(`insert into public.cueva_routine_publications(id,student_id,draft_revision,content,published_by,plan)
    values($1,$2,1,'Prueba',$3,$4::jsonb)`, [publication, owner.student, admin.id, JSON.stringify(plan)]);

  phase = "setup workout through HTTP, idempotent create and access control";
  const quick = weight => ({ mode: "quick", tracking_mode: "weight", weight_kg: weight, sets: [] });
  const record = { ...quick(40), id: entry, publication_id: publication, exercise_id: exercise, target_id: target };
  const edit = (revision, weight) => ({ ...quick(weight), entry_id: entry, revision });
  await api(null, "GET", null, 401);
  await api(other, "POST", { ...record, id: randomUUID() }, 403);
  const initial = await api(owner, "POST", record, 200);
  assert.equal(initial.result.entry.revision, 1);
  assert.deepEqual(await api(owner, "POST", record, 200), initial);
  await api(other, "PATCH", edit(1, 42), 403);
  await api(other, "DELETE", { entry_id: entry, revision: 1 }, 403);
  await api(admin, "PATCH", { ...edit(1, 42), student_id: other.student }, 403);
  await api(admin, "DELETE", { entry_id: entry, revision: 1 }, 403);
  const updated = await api(owner, "PATCH", edit(1, 45), 200);
  assert.equal(updated.result.entry.revision, 2);
  assert.deepEqual(await api(owner, "PATCH", edit(1, 45), 200), updated);
  await conflict("student stale edit", owner, "PATCH", edit(1, 46), /Actualizalo/);

  phase = "valid and idempotent administrator edit";
  const adminEdit = { mode: "sets", tracking_mode: "weight", student_id: owner.student, entry_id: entry,
    revision: 2, sets: [{ reps: 8, weight_kg: 50 }, { reps: 6, weight_kg: 55 }] };
  const adminUpdated = await api(admin, "PATCH", adminEdit, 200);
  assert.equal(adminUpdated.result.entry.revision, 3);
  assert.deepEqual(adminUpdated.result.sets, adminEdit.sets);
  assert.deepEqual(await api(admin, "PATCH", adminEdit, 200), adminUpdated);
  const afterEdit = await snapshot();
  assert.equal(afterEdit.audit.length, 1);
  assert.equal(afterEdit.audit[0].actor_user_id, admin.id);
  await conflict("administrator stale edit", admin, "PATCH", { ...adminEdit, sets: [{ reps: 9, weight_kg: 52 }] }, /Actualizalo/);
  await conflict("student stale delete", owner, "DELETE", { entry_id: entry, revision: 2 }, /Actualizá el historial/);

  phase = "valid student delete and retained audit";
  const deleted = await api(owner, "DELETE", { entry_id: entry, revision: 3 }, 200);
  assert.equal(deleted.result.deleted, true);
  assert.deepEqual(await snapshot(), { entry: null, sets: [], audit: afterEdit.audit });
  const history = await api(owner, "GET", null, 200, `?exercise_id=${exercise}`);
  assert.deepEqual(history.history.entries, []);
  console.log("PASS access isolation, valid create/edit/delete, exact retries and preserved administrative audit.");
} catch {
  console.error(`FAIL workout conflicts at ${phase}. Sensitive diagnostics omitted.`);
  process.exitCode = 1;
} finally {
  // The isolated stack is destroyed by its owner. Its immutable publications
  // and audit rows need no trigger or policy changes even in this fixture.
  await db.end();
}
