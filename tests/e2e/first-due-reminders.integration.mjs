import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { register } from "node:module";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

// Next resolves this marker at build time. The test loads the same server
// worker in Node with test transports and a disposable Auth/PostgREST stack.
register(`data:text/javascript,${encodeURIComponent(`export function resolve(name, context, next) {
  if (name === "server-only") return { url: "data:text/javascript,export {}", shortCircuit: true };
  return next(name, context);
}`)}`, import.meta.url);
const { createSupabaseNotificationWorker } = await import("../../src/lib/notifications/supabase-worker.ts");
const { createBrevoEmailProvider } = await import("../../src/lib/notifications/brevo-email-provider.ts");
const { createInternalInboxProvider } = await import("../../src/lib/notifications/internal-inbox-provider.ts");
const { createWebPushProvider } = await import("../../src/lib/notifications/web-push-provider.ts");

const { API_URL, DB_URL, ANON_KEY, CUEVA_SERVICE_KEY } = process.env;
assert.equal(process.env.CUEVA_PRODUCT_AUTH_LOCAL, "1");
for (const url of [API_URL, DB_URL]) assert.equal(new URL(url).hostname, "127.0.0.1");
const auth = { persistSession: false, autoRefreshToken: false };
const service = createClient(API_URL, CUEVA_SERVICE_KEY, { auth });
const db = new pg.Client({ connectionString: DB_URL });

async function data(result) {
  const { data: value, error } = await result;
  assert.ok(!error, error ? `Supabase ${error.code ?? error.status}: ${error.message}` : "");
  return value;
}

async function account(role) {
  const email = `first-due-${randomUUID()}@example.test`;
  const password = `Local!9-${randomUUID()}`;
  const { user } = await data(service.auth.admin.createUser({ email, password, email_confirm: true }));
  await db.query("insert into public.cueva_profiles(user_id,role) values($1,$2)", [user.id, role]);
  await db.query("insert into cueva_private.access_state(user_id,ready,session_not_before) values($1,true,now()-interval '1 minute')", [user.id]);
  const client = createClient(API_URL, ANON_KEY, { auth });
  await data(client.auth.signInWithPassword({ email, password }));
  return { id: user.id, email, client };
}

async function student(admin) {
  const pupil = await account("alumno");
  const studentId = randomUUID();
  await db.query("insert into public.cueva_students(id,first_name,last_name,email,joined_on) values($1,'Alumno','Local',$2,current_date)", [studentId, pupil.email]);
  await db.query(`insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
    values($1,$2,$3,'sent',$4,$5)`, [studentId, pupil.email, pupil.id, randomUUID(), admin.id]);
  return { ...pupil, studentId };
}

const prepare = () => data(service.rpc("cueva_prepare_first_due_reminders"));
const claim = () => data(service.rpc("cueva_claim_notification_deliveries", { p_batch_size: 25, p_lease_seconds: 300 }));
const startEmail = claimRow => data(service.rpc("cueva_mark_membership_email_started", {
  p_delivery_id: claimRow.delivery_id, p_lease_token: claimRow.lease_token,
}));
const allow = (only, enabled = true) => db.query(`update cueva_private.first_due_reminder_rollout
  set enabled=$1,only_student_id=$2,allow_all=false where singleton`, [enabled, only]);
const setDue = (admin, pupil, revision, date) => data(admin.client.rpc("cueva_membership_set_first_due", {
  p_operation: randomUUID(), p_student: pupil.studentId, p_expected: revision, p_due: date, p_reason: "Fecha de prueba aislada",
}));

async function bringForward(studentId) {
  // Advance the five-minute temporary hold in the disposable stack only.
  await db.query(`update public.cueva_notification_deliveries d set next_attempt_at=clock_timestamp()
    from public.cueva_notifications n where n.id=d.notification_id and n.first_due_student_id=$1 and d.status='pending'`, [studentId]);
}

async function localFinance(studentId) {
  return (await db.query(`select
    (select count(*)::int from public.cueva_periods where student_id=$1) as periods,
    (select count(*)::int from public.cueva_payments m join public.cueva_periods p on p.id=m.period_id
      where p.student_id=$1) as payments`, [studentId])).rows[0];
}

let phase = "setup";
try {
  await db.connect();
  assert.equal((await db.query("select count(*)::int as n from public.cueva_students")).rows[0].n, 0, "fresh disposable database required");
  const admin = await account("admin");
  const a = await student(admin);
  const b = await student(admin);
  const { rows: [clock] } = await db.query(`select today::text,(today+1)::text as tomorrow,(today+2)::text as later
    from (select (now() at time zone 'America/Argentina/Buenos_Aires')::date as today) date_ref`);
  await db.query("update cueva_private.membership_rollout set enabled=true where singleton");
  await setDue(admin, a, 0, clock.tomorrow);
  assert.equal((await a.client.rpc("cueva_prepare_first_due_reminders")).error?.code, "42501");
  assert.equal((await a.client.rpc("cueva_first_due_reminder_context", { p_notification: randomUUID() })).error?.code, "42501");
  assert.equal(await prepare(), 0, "feature starts disabled");

  phase = "scheduled time and first deadline without a period";
  await allow(a.studentId);
  await db.query("update public.cueva_notification_settings set send_time='24:00' where singleton");
  assert.equal(await prepare(), 2, "email and inbox only while there is no device");
  assert.deepEqual(await claim(), [], "no claim before the configured Buenos Aires time");
  const { rows: [notice] } = await db.query(`select id,period_id,scheduled_at=(($2::date+time '24:00')
    at time zone 'America/Argentina/Buenos_Aires') as scheduled_exact
    from public.cueva_notifications where first_due_student_id=$1`, [a.studentId, clock.today]);
  assert.equal(notice.period_id, null);
  assert.equal(notice.scheduled_exact, true);
  assert.deepEqual(await localFinance(a.studentId), { periods: 0, payments: 0 });

  const device = createECDH("prime256v1");
  device.generateKeys();
  const vapid = createECDH("prime256v1");
  vapid.generateKeys();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const [subscription] = await data(service.rpc("cueva_register_push_subscription", {
    p_student_id: a.studentId, p_endpoint: endpoint, p_p256dh: device.getPublicKey().toString("base64url"),
    p_auth_secret: randomBytes(16).toString("base64url"), p_expires_at: null,
  }));
  assert.equal(subscription.outcome, "registered");
  await db.query("insert into public.cueva_notification_preferences(student_id,push_enabled) values($1,true) on conflict(student_id) do update set push_enabled=true", [a.studentId]);
  await data(admin.client.rpc("cueva_update_notification_schedule", { p_send_time: "00:00" }));
  const messages = [];
  const pushes = [];
  const worker = createSupabaseNotificationWorker(service, {
    sendEmail: createBrevoEmailProvider({ apiKey: "synthetic", senderEmail: "gym@example.test", senderName: "CUEVA",
      fetchImpl: async (_url, init) => {
        messages.push(JSON.parse(init.body));
        return Response.json({ messageId: "synthetic-accepted" }, { status: 201 });
      } }),
    createInternal: createInternalInboxProvider(service),
    sendPush: createWebPushProvider(service, { publicKey: vapid.getPublicKey().toString("base64url"),
      privateKey: vapid.getPrivateKey().toString("base64url"), subject: "mailto:gym@example.test",
      fetchImpl: async (url, init) => {
        pushes.push({ sameEndpoint: url === endpoint, encoding: init.headers["Content-Encoding"], encrypted: init.body.byteLength > 100 });
        return new Response(null, { status: 201 });
      },
    }),
  });
  await Promise.all([worker(), worker()]);
  await worker();
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].to, [{ email: a.email }]);
  assert.equal(messages[0].subject, "Tu primera cuota vence mañana");
  assert.equal(messages[0].headers.idempotencyKey, notice.id);
  assert.deepEqual(pushes, [{ sameEndpoint: true, encoding: "aes128gcm", encrypted: true }]);
  const inbox = await data(a.client.from("cueva_notification_inbox").select("id,title,body").eq("notification_id", notice.id));
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].title, messages[0].subject);
  assert.match(inbox[0].body, /fecha límite de tu primera cuota/);
  assert.deepEqual(await data(b.client.from("cueva_notification_inbox").select("id").eq("notification_id", notice.id)), []);
  const { rows: delivered } = await db.query(`select channel,status,attempt_count from public.cueva_notification_deliveries
    where notification_id=$1 order by channel`, [notice.id]);
  assert.deepEqual(delivered, ["email", "internal", "push"].map(channel => ({ channel, status: "sent", attempt_count: 1 })));
  assert.deepEqual(await localFinance(a.studentId), { periods: 0, payments: 0 });
  console.log("PASS first due without quota: Buenos Aires schedule, one inbox/email/encrypted Push after concurrent execution and replay, RLS isolation, no financial writes.");

  phase = "changed deadline, pending receipt and settled first period after claim";
  await allow(b.studentId);
  await setDue(admin, b, 0, clock.tomorrow);
  await db.query("insert into public.cueva_prices(id,effective_month,cents,actor) values($1,date_trunc('month',$2::date)::date,10000,$3)", [randomUUID(), clock.today, admin.id]);
  const period = await data(b.client.rpc("cueva_membership_open", { p_student: null, p_previous: null }));
  assert.equal(await prepare(), 2);
  let claims = await claim();
  assert.deepEqual(claims.map(row => row.channel).sort(), ["email", "internal"]);
  await setDue(admin, b, 1, clock.later);
  assert.equal((await startEmail(claims.find(row => row.channel === "email")))[0].started, false);
  await setDue(admin, b, 2, clock.tomorrow);
  await bringForward(b.studentId);
  claims = await claim();
  assert.equal(claims.length, 2);
  const receipt = randomUUID();
  await db.query(`insert into public.cueva_payment_receipts(id,student_id,period_id,submitted_by,object_path,media_type,file_size,file_hash)
    values($1,$2,$3,$4,$5,'application/pdf',100,repeat('a',64))`, [receipt, b.studentId, period, b.id, `${b.studentId}/${receipt}.pdf`]);
  const internal = claims.find(row => row.channel === "internal");
  const [held] = await data(service.rpc("cueva_create_notification_inbox_guarded", {
    p_delivery_id: internal.delivery_id, p_lease_token: internal.lease_token, p_student_id: b.studentId,
    p_user_id: b.id, p_title: "Primera cuota", p_body: "Aviso sintético", p_expected_balance_cents: 0,
  }));
  assert.equal(held.created, false);
  assert.equal(held.reason, "first_due_receipt_pending");
  assert.equal((await startEmail(claims.find(row => row.channel === "email")))[0].started, false);
  assert.deepEqual(await localFinance(b.studentId), { periods: 1, payments: 0 });

  assert.equal(await data(admin.client.rpc("cueva_receipt_review", { p_id: receipt, p_operation: randomUUID(),
    p_action: "reject", p_cents: null, p_paid_on: null, p_method: null, p_detail: null, p_reason: "Caso de prueba" })), "rejected");
  await bringForward(b.studentId);
  claims = await claim();
  assert.equal(claims.length, 2);
  assert.ok(claims.every(row => row.attempt_number === 1), "temporary holds never consumed attempts");
  await data(admin.client.rpc("cueva_membership_cash_payment", { p_operation: randomUUID(), p_student: b.studentId,
    p_previous: null, p_cents: "10000", p_paid_on: clock.today }));
  assert.equal((await startEmail(claims.find(row => row.channel === "email")))[0].started, false);
  assert.equal(await prepare(), 0);
  assert.deepEqual(await claim(), []);
  assert.deepEqual(await localFinance(b.studentId), { periods: 1, payments: 1 });
  assert.deepEqual(await data(b.client.from("cueva_notification_inbox").select("id")), []);
  console.log("PASS first due with open quota: changed deadline, pending receipt and settlement suppressed reserved sends; rejected receipt releases the hold, finance remains unchanged by the worker.");
} catch (error) {
  console.error(`FAIL first due reminders at ${phase}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
