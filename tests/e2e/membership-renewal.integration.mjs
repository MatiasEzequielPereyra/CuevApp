import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { chromium, expect } from "@playwright/test";
import pg from "pg";
import sharp from "sharp";

const { API_URL, DB_URL, CUEVA_PRODUCT_ORIGIN: origin, CUEVA_SERVICE_KEY, MIGRATION_EVIDENCE } = process.env;
assert.equal(process.env.CUEVA_PRODUCT_AUTH_LOCAL, "1");
for (const url of [API_URL, DB_URL, origin]) assert.equal(new URL(url).hostname, "127.0.0.1");
const service = createClient(API_URL, CUEVA_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const db = new pg.Client({ connectionString: DB_URL });
const studentId = randomUUID();
let browser;
let rolloutEnabled = false;
let phase = "setup";

async function account(role) {
  const email = `fin-renewal-${randomUUID()}@example.test`;
  const password = `Local!9-${randomUUID()}`;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  assert.ok(!error && data.user, "synthetic account created");
  const id = data.user.id;
  await db.query("insert into public.cueva_profiles(user_id,role) values($1,$2)", [id, role]);
  await db.query("insert into cueva_private.access_state(user_id,ready,session_not_before) values($1,true,now()-interval '1 minute')", [id]);
  const context = await browser.newContext();
  const logged = await context.request.post(origin + "/api/acceso/ingresar", {
    headers: { origin }, form: { email, password }, maxRedirects: 0,
  });
  assert.equal(logged.status(), 303, "real Auth login");
  return { id, email, context };
}

async function api(context, path, data) {
  return context.request.post(origin + path, { headers: { origin }, data });
}

async function evidence(page, name, target = page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (MIGRATION_EVIDENCE) await target.screenshot({
    path: join(MIGRATION_EVIDENCE, `fin002-ux-${name}.png`),
    style: "nextjs-portal { display: none; }",
  });
}

async function memberRows() {
  const { rows } = await db.query(`select c.period_id, p.cents, cueva_private.receipt_balance(p.id) as balance
    from cueva_private.membership_cycles c join public.cueva_periods p on p.id=c.period_id
    where c.student_id=$1 order by c.opened_at,c.period_id`, [studentId]);
  return rows;
}

try {
  await db.connect();
  browser = await chromium.launch();
  const admin = await account("admin");
  const student = await account("alumno");
  await db.query("insert into public.cueva_students(id,first_name,last_name,email,joined_on) values($1,'Alumno','Sintético',$2,current_date)", [studentId, student.email]);
  await db.query(`insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
    values($1,$2,$3,'sent',$4,$5)`, [studentId, student.email, student.id, randomUUID(), admin.id]);
  await db.query("update cueva_private.membership_rollout set enabled=true where singleton");
  rolloutEnabled = true;
  const { rows: [clock] } = await db.query(`select today::text as today,(today+11)::text as first,
    (today+12)::text as second,(today+13)::text as third from
    (select (now() at time zone 'America/Argentina/Buenos_Aires')::date as today) local_clock`);
  const displayDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;
  await db.query(`insert into public.cueva_prices(id,effective_month,cents,actor)
    values($1, date_trunc('month',$2::date)::date,10000,$3) on conflict(effective_month) do nothing`,
  [randomUUID(), clock.today, admin.id]);

  phase = "first due date before opening a quota";
  const duesPage = await admin.context.newPage();
  await duesPage.setViewportSize({ width: 1440, height: 900 });
  await duesPage.goto(origin + `/pagos?vista=vencimientos&alumno=${studentId}`);
  await expect(duesPage.getByText("Todavía no hay una fecha límite configurada.")).toBeVisible();
  await duesPage.getByLabel("Fecha límite de la primera cuota").fill(displayDate(clock.first));
  await duesPage.getByLabel("Motivo", { exact: true }).fill("Fecha acordada al ingreso");
  await duesPage.getByRole("button", { name: "Guardar fecha límite" }).press("Enter");
  await expect(duesPage.locator(`#first-due ~ p time[datetime="${clock.first}"]`)).toHaveText(displayDate(clock.first));
  const adjustments = [clock.second, clock.third].map(due => ({
    op: randomUUID(), p: { kind: "renewal_first_due", student_id: studentId, expected_revision: 1, due, reason: "Reprogramación acordada" },
  }));
  assert.equal((await api(student.context, "/api/pagos", adjustments[0])).status(), 403);
  const dueResponses = await Promise.all(adjustments.map(change => api(admin.context, "/api/pagos", change)));
  assert.deepEqual(dueResponses.map(response => response.status()).sort(), [200, 409]);
  const winning = adjustments[dueResponses.findIndex(response => response.ok())];
  assert.equal((await api(admin.context, "/api/pagos", winning)).status(), 200);
  const firstDue = winning.p.due;
  const { rows: dueLedger } = await db.query(`select revision,due_on::text,actor from cueva_private.membership_first_due_versions
    where student_id=$1 order by revision`, [studentId]);
  assert.deepEqual(dueLedger, [{ revision: 1, due_on: clock.first, actor: admin.id }, { revision: 2, due_on: firstDue, actor: admin.id }]);
  assert.equal((await db.query("select count(*) from public.cueva_periods where student_id=$1", [studentId])).rows[0].count, "0");
  assert.equal((await db.query(`select count(*) from public.cueva_payments m join public.cueva_periods p on p.id=m.period_id
    where p.student_id=$1`, [studentId])).rows[0].count, "0");
  await duesPage.reload();
  await duesPage.getByText("Historial de la primera cuota").click();
  await expect(duesPage.getByText("Fecha acordada al ingreso")).toBeVisible();
  await evidence(duesPage, "primera-cuota-admin");

  phase = "automatic first receipt";
  const page = await student.context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(origin + "/mi-membresia");
  await expect(page.getByRole("heading", { name: "Mi Membresía" })).toBeVisible();
  await expect(page.getByText("Sin vigencia confirmada")).toBeVisible();
  await expect(page.getByText("Fecha límite de la primera cuota", { exact: true })).toBeVisible();
  await expect(page.locator(`time[datetime="${firstDue}"]`)).toBeVisible();
  await evidence(page, "primera-cuota-alumno");
  assert.equal((await memberRows()).length, 0, "reading a quote does not create a debt");
  await expect(page.getByRole("button", { name: "Pagar", exact: true })).toHaveCount(0);
  const destination = { version: 0, holder: "Titular de prueba", alias: "cueva.prueba",
    account: "0".repeat(22), institution: "Entidad de prueba", enabled: true };
  phase = "transfer settings and roles";
  assert.equal((await fetch(origin + "/api/transferencia")).status, 401);
  assert.equal((await api(student.context, "/api/transferencia", destination)).status(), 403);
  assert.equal((await api(admin.context, "/api/transferencia", { ...destination, alias: "invalido!" })).status(), 400);
  assert.equal((await api(admin.context, "/api/transferencia", { ...destination, account: "123" })).status(), 400);
  const accountPage = await admin.context.newPage();
  await accountPage.setViewportSize({ width: 1440, height: 900 });
  await accountPage.emulateMedia({ colorScheme: "light" });
  await accountPage.goto(origin + "/mi-cuenta");
  await expect(accountPage.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(accountPage.getByText("Transferencias deshabilitadas", { exact: true })).toBeVisible();
  await expect(accountPage.getByText("Todavía no hay datos bancarios guardados.")).toBeVisible();
  const editDestination = accountPage.locator('form[action="/api/transferencia"]');
  await editDestination.getByLabel("Titular", { exact: true }).fill(destination.holder);
  await editDestination.getByLabel("Alias", { exact: true }).fill(destination.alias);
  await editDestination.getByRole("checkbox", { name: "Habilitar transferencias" }).check();
  const saveDestination = editDestination.getByRole("button", { name: "Guardar datos de transferencia" });
  await saveDestination.focus();
  await saveDestination.press("Enter");
  await expect(accountPage.getByText("Transferencias habilitadas", { exact: true })).toBeVisible();
  const saved = accountPage.getByRole("region", { name: "Datos guardados" });
  await expect(saved.getByRole("textbox", { name: "Alias", exact: true })).toHaveValue(destination.alias);
  await expect(saved.getByRole("textbox", { name: "CBU o CVU" })).toHaveCount(0);
  assert.equal((await db.query("select account from cueva_private.transfer_destination_versions where version=1")).rows[0].account, null);
  assert.equal((await api(admin.context, "/api/transferencia", destination)).status(), 409);
  const concurrent = await Promise.all([
    api(admin.context, "/api/transferencia", { ...destination, version: 1 }),
    api(admin.context, "/api/transferencia", { ...destination, version: 1 }),
  ]);
  assert.deepEqual(concurrent.map(response => response.status()).sort(), [200, 409]);
  const { rows: [configuration] } = await db.query(`select count(*)::integer as versions,
    bool_and(actor=$1) as audited from cueva_private.transfer_destination_versions`, [admin.id]);
  assert.deepEqual(configuration, { versions: 2, audited: true });
  assert.equal((await admin.context.request.get(origin + "/api/transferencia")).status(), 409);

  phase = "bank settings without JavaScript";
  const offlineJs = await browser.newContext({ javaScriptEnabled: false, storageState: await admin.context.storageState() });
  const settings = await offlineJs.newPage();
  await settings.goto(origin + "/mi-cuenta");
  const settingsForm = settings.locator('form[action="/api/transferencia"]');
  await settingsForm.getByLabel("Titular", { exact: true }).fill("Otro titular sintético");
  await settingsForm.getByLabel("Alias", { exact: true }).fill("otro.alias.prueba");
  await settingsForm.getByLabel("CBU o CVU (opcional)", { exact: true }).fill("1".repeat(22));
  const [native] = await Promise.all([
    settings.waitForNavigation(),
    settings.getByRole("button", { name: "Guardar datos de transferencia" }).click(),
  ]);
  assert.equal(native.request().method(), "POST");
  assert.equal(native.status(), 400);
  assert.equal(settings.url(), origin + "/api/transferencia");
  assert.equal((await db.query("select max(version) as version from cueva_private.transfer_destination_versions")).rows[0].version, 2);
  await offlineJs.close();

  phase = "transfer continuation";
  await page.reload();
  const pay = page.getByRole("button", { name: "Pagar", exact: true });
  const dialog = page.getByRole("dialog", { name: "Pagar mi cuota" });
  const showBankData = dialog.getByText("Ver datos para transferir", { exact: true });
  const present = page.getByRole("button", { name: "Ya transferí · Cargar comprobante" });
  for (const [width, colorScheme] of [[360, "light"], [390, "dark"], [1440, "light"], [1440, "dark"]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await pay.focus();
    await pay.press("Enter");
    await showBankData.focus();
    await showBankData.press("Enter");
    await expect(dialog.getByRole("link", { name: "Abrir sitio web de Mercado Pago" })).toHaveAttribute("href", "https://www.mercadopago.com.ar/");
    await expect(dialog.getByRole("textbox", { name: "Alias", exact: true })).toHaveValue(destination.alias);
    const cbu = dialog.getByRole("textbox", { name: "CBU o CVU" });
    await expect(cbu).toHaveValue(destination.account);
    assert.equal(await cbu.evaluate(input => {
      const style = getComputedStyle(input);
      const drawing = document.createElement("canvas").getContext("2d");
      drawing.font = `${style.fontSize} ${style.fontFamily}`;
      return drawing.measureText(input.value).width <= input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    }), true, "all 22 digits fit in the visible input");
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await evidence(page, `pagar-${width}-${colorScheme}`);
    await page.keyboard.press("Escape");
    await expect(pay).toBeFocused();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await pay.press("Enter");
  await showBankData.click();
  await student.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = dialog.getByRole("button", { name: "Copiar CBU o CVU" });
  await copy.focus();
  await copy.press("Enter");
  await expect(dialog.getByText("CBU o CVU copiado.")).toBeVisible();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), destination.account);
  await expect(dialog.getByText("pegá el alias", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Cerrar" }).click();
  await expect(pay).toBeFocused();
  await expect(present).toBeVisible();
  await expect(page.getByText("Pendiente de aprobación", { exact: true })).toHaveCount(0);
  assert.equal((await memberRows()).length, 0);
  for (const field of ["destination", "amount"]) {
    phase = `changed transfer ${field}`;
    if (field === "destination") {
      assert.equal((await api(admin.context, "/api/transferencia", { ...destination, alias: "cueva.nueva", version: 2 })).status(), 200);
    } else {
      await page.route("**/api/transferencia", async route => {
        const original = await route.fetch();
        const quote = await original.json();
        await route.fulfill({ response: original, json: { ...quote, cents: String(BigInt(quote.cents) + 100n) } });
      });
    }
    await pay.click();
    await expect(dialog.getByText("Cambió la cuota, el importe o el destino.", { exact: false })).toBeVisible();
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await present.click();
    await expect(page.getByText("Cambió la cuota, el importe o el destino.", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Archivo del comprobante")).toBeHidden();
    if (field === "amount") await page.unroute("**/api/transferencia");
    await pay.click();
    await showBankData.click();
    await expect(dialog.getByRole("textbox", { name: "Alias", exact: true })).toHaveValue("cueva.nueva");
    await dialog.getByRole("button", { name: "Cerrar" }).click();
  }
  const image = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="245">
    <rect width="420" height="245" fill="white"/>
    <rect width="420" height="8" fill="#5955ed"/>
    <g font-family="sans-serif" fill="#171720">
      <text x="24" y="56" font-size="23" font-weight="700">Comprobante de prueba</text>
      <text x="24" y="96" font-size="16">Transferencia simulada</text>
      <text x="24" y="150" font-size="17">Destino ficticio para el laboratorio</text>
      <text x="24" y="200" font-size="15">Sin valor de pago</text>
    </g>
  </svg>`)).png().toBuffer();
  const file = { name: "cuota.png", mimeType: "image/png", buffer: image };
  phase = "manual receipt after switching accounts";
  const other = await account("alumno");
  const otherStudent = randomUUID();
  await db.query("insert into public.cueva_students(id,first_name,last_name,email,joined_on) values($1,'Alumno','Alterno',$2,current_date)", [otherStudent, other.email]);
  await db.query(`insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
    values($1,$2,$3,'sent',$4,$5)`, [otherStudent, other.email, other.id, randomUUID(), admin.id]);
  await present.focus();
  await present.press("Enter");
  await page.getByLabel("Archivo del comprobante").setInputFiles(file);
  await expect(page.getByRole("img", { name: "Vista previa del comprobante" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Revisá el comprobante" })).toContainText("Cuota con vencimiento");
  const studentCookies = await student.context.cookies();
  await student.context.clearCookies();
  await student.context.addCookies(await other.context.cookies());
  assert.equal((await (await student.context.request.get(origin + "/api/transferencia")).json()).owner, other.id);
  await page.getByRole("button", { name: "Enviar comprobante" }).click();
  await expect(page.getByText("Cambió la cuota o el destino.", { exact: false })).toBeVisible();
  assert.equal((await api(other.context, "/api/membresia", { expectedOwner: student.id, previous: null })).status(), 403);
  const { rows: [blocked] } = await db.query(`select
    (select count(*)::integer from public.cueva_periods where student_id=any($1::uuid[])) as periods,
    (select count(*)::integer from cueva_private.receipt_uploads where actor=any($2::uuid[])) as reserves,
    (select count(*)::integer from public.cueva_payment_receipts where student_id=any($1::uuid[])) as receipts`, [[studentId, otherStudent], [student.id, other.id]]);
  assert.deepEqual(blocked, { periods: 0, reserves: 0, receipts: 0 });
  const otherOpen = await api(other.context, "/api/membresia", { expectedOwner: other.id, previous: null });
  assert.equal(otherOpen.status(), 200);
  const otherPeriod = (await otherOpen.json()).period;
  for (const action of ["prepare", "submit"]) {
    const result = await api(other.context, "/api/comprobantes", { action, expectedOwner: student.id,
      period: otherPeriod, id: randomUUID(), uploadId: randomUUID(), type: "image/png", extension: "png",
      size: image.length, hash: createHash("sha256").update(image).digest("hex") });
    assert.equal(result.status(), 403);
  }
  const { rows: [unchanged] } = await db.query(`select
    (select count(*)::integer from cueva_private.receipt_uploads where period_id=$1) as reserves,
    (select count(*)::integer from public.cueva_payment_receipts where period_id=$1) as receipts`, [otherPeriod]);
  assert.deepEqual(unchanged, { reserves: 0, receipts: 0 });
  await student.context.clearCookies();
  await student.context.addCookies(studentCookies);
  phase = "valid continuation and receipt";
  await page.reload();
  await present.click();
  await expect(page.getByLabel("Archivo del comprobante")).toBeFocused();
  await page.getByLabel("Archivo del comprobante").setInputFiles(file);
  await expect(page.getByRole("img", { name: "Vista previa del comprobante" })).toBeVisible();
  assert.equal((await memberRows()).length, 0, "preview does not create a debt");
  await evidence(page, "alumno-vista-previa", page.getByRole("region", { name: "Revisá el comprobante" }));
  await page.getByRole("button", { name: "Enviar comprobante" }).click();
  await expect(page.getByRole("link", { name: "Abrir comprobante" })).toBeVisible();
  await expect(page.getByText("Pendiente de aprobación", { exact: true })).toBeVisible();
  await expect(page.getByText("Sin vigencia confirmada")).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile viewport has no horizontal overflow");
  await evidence(page, "alumno-pendiente");
  const [quota] = await memberRows();
  assert.ok(quota?.period_id);
  assert.equal((await db.query("select due_on::text from public.cueva_periods where id=$1", [quota.period_id])).rows[0].due_on, firstDue);
  phase = "correct the first open unpaid period";
  await duesPage.reload();
  const openDue = duesPage.getByLabel("Fecha límite de la primera cuota");
  await expect(openDue).toHaveValue(displayDate(firstDue));
  await openDue.fill(displayDate(clock.today));
  await duesPage.getByLabel("Motivo", { exact: true }).fill("Corrección de cuota impaga");
  await duesPage.getByRole("button", { name: "Guardar fecha límite" }).click();
  await expect(duesPage.locator(`#first-due ~ p time[datetime="${clock.today}"]`)).toBeVisible();
  const stale = { op: randomUUID(), p: { ...winning.p, expected_revision: 2, due: clock.first } };
  assert.equal((await api(admin.context, "/api/pagos", stale)).status(), 409);
  const { rows: [corrected] } = await db.query(`select p.due_on::text,p.cents::text,v.previous_due::text,
    (select count(*)::integer from public.cueva_payments where period_id=p.id) as payments,
    (select count(*)::integer from cueva_private.membership_cycle_events where period_id=p.id) as events
    from public.cueva_periods p join cueva_private.membership_first_due_versions v on v.period_id=p.id
    where p.id=$1 and v.revision=3`, [quota.period_id]);
  assert.deepEqual(corrected, { due_on: clock.today, cents: quota.cents, previous_due: firstDue, payments: 0, events: 0 });
  await page.reload();
  await expect(page.locator(`time[datetime="${clock.today}"]`).first()).toBeVisible();
  await expect(page.getByText("Sin vigencia confirmada")).toBeVisible();
  const upcomingUrl = origin + "/pagos?vista=vencimientos&filtro=proximos";
  await duesPage.goto(upcomingUrl);
  const openFirstRow = duesPage.getByRole("link", { name: /Sintético, Alumno/ });
  await expect(openFirstRow).toContainText("Primera cuota");
  await evidence(duesPage, "primera-cuota-impaga-en-listado");
  const { rows: [receipt] } = await db.query("select id,state,payment_id from public.cueva_payment_receipts where period_id=$1", [quota.period_id]);
  assert.ok(receipt?.state === "pending" && receipt.payment_id === null);
  assert.equal((await memberRows()).length, 1);
  const firstReplay = await api(student.context, "/api/membresia", { expectedOwner: student.id, previous: null });
  assert.equal(firstReplay.status(), 200);
  assert.equal((await firstReplay.json()).period, quota.period_id);

  phase = "admin partial receipt and cash";
  const price = BigInt(quota.cents);
  const partial = (price / 200n) * 100n;
  assert.ok(partial > 0n && partial < price);
  const review = { id: receipt.id, operation: randomUUID(), action: "approve", amount: String(partial / 100n), date: clock.today, method: "transferencia" };
  const queue = await admin.context.newPage();
  for (const [width, colorScheme] of [[390, "dark"], [1440, "light"]]) {
    await queue.setViewportSize({ width, height: 900 });
    await queue.emulateMedia({ colorScheme });
    await queue.goto(origin + "/pagos/comprobantes");
    await expect(queue.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const card = queue.getByRole("article").filter({ has: queue.getByRole("heading", { name: "Alumno Sintético" }) });
    await expect(card.getByText("Saldo vigente")).toBeVisible();
    const decide = card.getByText("Revisar comprobante", { exact: true });
    await decide.focus();
    await decide.press("Enter");
    await expect(card.getByLabel("Decisión")).toBeVisible();
    await evidence(queue, `revision-${width}-${colorScheme}`);
    const open = card.getByRole("button", { name: "Ver comprobante" });
    await open.focus();
    await open.press("Enter");
    await expect(queue.getByRole("img", { name: "Comprobante de pago" })).toBeVisible();
    if (width === 1440) await evidence(queue, "admin-archivo");
    await queue.keyboard.press("Escape");
    await expect(open).toBeFocused();
  }
  assert.equal((await api(student.context, "/api/comprobantes/revisar", review)).status(), 403);
  assert.equal((await api(admin.context, "/api/comprobantes/revisar", review)).status(), 200);
  const partialCorrection = { op: randomUUID(), p: { ...winning.p, expected_revision: 3, due: clock.first } };
  assert.equal((await api(admin.context, "/api/pagos", partialCorrection)).status(), 409);
  await page.reload();
  await expect(page.getByText("Sin vigencia confirmada")).toBeVisible();
  const partialQuote = await student.context.request.get(origin + "/api/transferencia");
  assert.equal(partialQuote.status(), 200);
  assert.equal((await partialQuote.json()).cents, String(price - partial));
  const cash = { op: randomUUID(), p: { kind: "renewal_cash", student_id: studentId, previous: null, cents: String(price - partial), paid_on: clock.today } };
  assert.equal((await api(admin.context, "/api/pagos", cash)).status(), 200);
  assert.equal((await api(admin.context, "/api/pagos", cash)).status(), 200);
  const { rows: [totals] } = await db.query(`select (select count(*) from public.cueva_payments where period_id=$1) as payments,
    (select count(*) from cueva_private.membership_cycle_events where period_id=$1 and kind='settled') as settlements`, [quota.period_id]);
  assert.deepEqual(totals, { payments: "2", settlements: "1" });
  assert.equal((await db.query(`select starts_on::text from cueva_private.membership_cycle_events
    where period_id=$1 and kind='settled'`, [quota.period_id])).rows[0].starts_on, clock.today);
  await page.reload();
  await expect(page.getByText("Sin vigencia confirmada")).toHaveCount(0);
  await expect(page.getByText("Próximo vencimiento")).toBeVisible();

  phase = "remove CBU and complete alias-only receipt";
  await accountPage.reload();
  await expect(saved.getByRole("textbox", { name: "CBU o CVU" })).toHaveValue(destination.account);
  await evidence(accountPage, "admin-destino");
  await editDestination.getByLabel("CBU o CVU (opcional)").fill("");
  await saveDestination.click();
  await expect(saved.getByRole("textbox", { name: "CBU o CVU" })).toHaveCount(0);
  await expect(accountPage.getByText("Transferencias habilitadas", { exact: true })).toBeVisible();
  const { rows: versions } = await db.query("select version, account from cueva_private.transfer_destination_versions order by version");
  assert.deepEqual(versions, [
    { version: 1, account: null }, { version: 2, account: destination.account },
    { version: 3, account: destination.account }, { version: 4, account: null },
  ]);
  const aliasPage = await other.context.newPage();
  await aliasPage.setViewportSize({ width: 390, height: 844 });
  await aliasPage.emulateMedia({ colorScheme: "light" });
  await aliasPage.goto(origin + "/mi-membresia");
  await expect(aliasPage.locator("html")).toHaveAttribute("data-theme", "light");
  await aliasPage.getByRole("button", { name: "Pagar", exact: true }).click();
  const aliasDialog = aliasPage.getByRole("dialog", { name: "Pagar mi cuota" });
  await aliasDialog.getByText("Ver datos para transferir", { exact: true }).click();
  await expect(aliasDialog.getByRole("textbox", { name: "Alias", exact: true })).toHaveValue("cueva.nueva");
  await expect(aliasDialog.getByRole("textbox", { name: "CBU o CVU" })).toHaveCount(0);
  await evidence(aliasPage, "solo-alias");
  phase = "return from the simulated website without transferring";
  const bankUrl = "https://www.mercadopago.com.ar/";
  let webUnavailable = false;
  await other.context.route(bankUrl, route => webUnavailable ? route.abort("failed")
    : route.fulfill({ contentType: "text/html", body: "<h1>Banco de prueba</h1>" }));
  const web = aliasDialog.getByRole("link", { name: "Abrir sitio web de Mercado Pago" });
  const [openedWeb] = await Promise.all([other.context.waitForEvent("page"), web.click()]);
  await openedWeb.getByRole("heading", { name: "Banco de prueba" }).waitFor();
  await openedWeb.close();
  await aliasPage.bringToFront();
  phase = "failed website opening preserves the alias and manual receipt";
  webUnavailable = true;
  await Promise.all([
    other.context.waitForEvent("requestfailed", { predicate: request => request.url() === bankUrl }),
    web.click(),
  ]);
  await expect(aliasDialog.getByText("Si el sitio no abre", { exact: false })).toBeVisible();
  await expect(aliasDialog.getByRole("textbox", { name: "Alias", exact: true })).toHaveValue("cueva.nueva");
  await aliasPage.bringToFront();
  await aliasDialog.getByRole("button", { name: "Cerrar" }).click();
  await expect(aliasPage.getByRole("button", { name: "Pagar", exact: true })).toBeFocused();
  await expect(aliasPage.getByText("Pendiente de aprobación", { exact: true })).toHaveCount(0);
  assert.equal((await db.query("select count(*) from public.cueva_payment_receipts where period_id=$1", [otherPeriod])).rows[0].count, "0");
  phase = "manual alias-only receipt and rejection";
  await aliasPage.getByRole("button", { name: "Ya transferí · Cargar comprobante" }).click();
  await aliasPage.getByLabel("Archivo del comprobante").setInputFiles(file);
  await expect(aliasPage.getByRole("img", { name: "Vista previa del comprobante" })).toBeVisible();
  await aliasPage.getByRole("button", { name: "Enviar comprobante" }).click();
  await expect(aliasPage.getByText("Pendiente de aprobación", { exact: true })).toBeVisible();
  await queue.reload();
  const aliasCard = queue.getByRole("article").filter({ has: queue.getByRole("heading", { name: "Alumno Alterno" }) });
  await aliasCard.getByText("Revisar comprobante", { exact: true }).click();
  await aliasCard.getByLabel("Decisión").selectOption("reject");
  await aliasCard.getByLabel("Motivo visible para el alumno").fill("Comprobante de prueba");
  await aliasCard.getByRole("button", { name: "Rechazar comprobante" }).click();
  await expect(aliasCard).toHaveCount(0);
  assert.equal((await db.query("select state from public.cueva_payment_receipts where period_id=$1", [otherPeriod])).rows[0].state, "rejected");

  phase = "admin pages";
  const desk = await admin.context.newPage();
  await desk.setViewportSize({ width: 1440, height: 900 });
  await desk.emulateMedia({ colorScheme: "light" });
  await desk.goto(origin + "/cuenta");
  await expect(desk.getByText("Membresías vencidas", { exact: true })).toBeVisible();
  await desk.goto(origin + `/alumnos?id=${studentId}`);
  await expect(desk.getByRole("link", { name: "Ver historial y corregir vencimiento" })).toBeVisible();
  await desk.goto(origin + `/pagos?alumno=${studentId}`);
  await expect(desk.getByRole("heading", { name: "Vigencia y renovación" })).toBeVisible();
  await expect(desk.getByRole("heading", { name: "Crear período mensual" })).toHaveCount(0);
  await expect(desk.getByText("Corregir vencimiento", { exact: true })).toBeVisible();
  assert.equal(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (MIGRATION_EVIDENCE) await desk.screenshot({ path: join(MIGRATION_EVIDENCE, "fin-renovacion-admin.png"), fullPage: true });

  phase = "renewal roster";
  await desk.goto(origin + "/alumnos?q=Sint%C3%A9tico");
  await expect(desk.getByText("Cuota: Al día", { exact: true }).first()).toBeVisible();

  phase = "legacy student fixture";
  const legacyStudent = randomUUID();
  const legacyQuota = randomUUID();
  const legacyPayment = randomUUID();
  await db.query(`insert into public.cueva_students(id,first_name,last_name,email,joined_on)
    values($1,'Ficha','Histórica',$2,date '2020-01-15')`, [legacyStudent, `${legacyStudent}@example.test`]);
  phase = "legacy quota fixture";
  await db.query(`insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor)
    select $1,$2,(date_trunc('month',$3::timestamp)-interval '1 month')::date,
      (date_trunc('month',$3::timestamp)-interval '1 month')::date+14,cents,price_id,$4
    from public.cueva_periods where id=$5`, [legacyQuota, legacyStudent, clock.today, admin.id, quota.period_id]);
  phase = "legacy payment fixture";
  await db.query(`insert into public.cueva_payments(id,period_id,cents,paid_on,method,actor)
    values($1,$2,$3,$4::date,'efectivo',$5)`, [legacyPayment, legacyQuota, String(price), clock.today, admin.id]);
  phase = "legacy adoption preview";
  await desk.goto(origin + `/pagos?alumno=${legacyStudent}`);
  const adopt = desk.locator("summary").filter({ hasText: "Incorporar cuota histórica pagada" });
  await expect(adopt).toBeVisible();
  await adopt.focus();
  await expect(adopt).toBeFocused();
  await adopt.press("Enter");
  phase = "legacy adoption confirmation";
  await desk.getByRole("button", { name: "Confirmar incorporación" }).click();
  await expect(adopt).toHaveCount(0);
  const { rows: [adoption] } = await db.query(`select p.id,m.id as payment,p.cents::text,p.renewal_cycle
    from cueva_private.membership_legacy_adoptions a
    join public.cueva_periods p on p.id=a.period_id
    join public.cueva_payments m on m.period_id=p.id where a.student_id=$1`, [legacyStudent]);
  assert.deepEqual(adoption, { id: legacyQuota, payment: legacyPayment, cents: String(price), renewal_cycle: true });
  phase = "roster across period months";
  await desk.goto(origin + "/alumnos?q=Hist%C3%B3rica");
  await expect(desk.getByText("Cuota: Al día", { exact: true })).toBeVisible();

  phase = "dashboard and filtered upcoming list share the inclusive window";
  const { rows: [window] } = await db.query(`select ($1::date-1)::text as yesterday,
    ($1::date+3)::text as last,($1::date+4)::text as outside`, [clock.today]);
  const { rows: [coverage] } = await db.query(`select expires_on::text from cueva_private.membership_cycle_events
    where period_id=$1 and kind='settled'`, [quota.period_id]);
  const moveCoverage = { op: randomUUID(), p: { kind: "renewal_due", period_id: quota.period_id, student_id: studentId,
    expected_due: coverage.expires_on, due: window.last, reason: "Fecha de vigencia del caso de prueba" } };
  assert.equal((await api(admin.context, "/api/pagos", moveCoverage)).status(), 200);
  for (const [lastName, due] of [["Primero", clock.today], ["Anterior", window.yesterday],
    ["Posterior", window.outside], ["Sinfecha", null]]) {
    const id = randomUUID();
    await db.query(`insert into public.cueva_students(id,first_name,last_name,email,joined_on)
      values($1,'Caso',$2,$3,current_date)`, [id, lastName, `${id}@example.test`]);
    if (due) assert.equal((await api(admin.context, "/api/pagos", { op: randomUUID(),
      p: { kind: "renewal_first_due", student_id: id, expected_revision: 0, due, reason: "Ventana de prueba" },
    })).status(), 200);
  }
  await desk.goto(origin + "/cuenta");
  const soon = desk.getByRole("link", { name: /Próximos a vencer/ });
  await expect(soon.locator("strong")).toHaveText("2");
  await soon.click();
  await expect(desk).toHaveURL(upcomingUrl);
  const dueList = desk.getByRole("region", { name: "Próximos a vencer" });
  await expect(dueList.getByRole("listitem")).toHaveCount(2);
  await expect(dueList.getByRole("listitem").nth(0)).toContainText("Primero, Caso");
  await expect(dueList.getByRole("listitem").nth(0)).toContainText("Primera cuota");
  await expect(dueList.getByRole("listitem").nth(1)).toContainText("Sintético, Alumno");
  await expect(dueList.getByRole("listitem").nth(1)).toContainText("Membresía");
  const orderedDates = await dueList.locator("time").evaluateAll(nodes => nodes.map(node => node.getAttribute("datetime")));
  assert.deepEqual(orderedDates, [clock.today, window.last]);
  await evidence(desk, "proximos-vencimientos");
  console.log("PASS renewal: first deadline CAS and audit before a quota, web exit and manual receipts, settlement, roles and legacy adoption.");
} catch (error) {
  const databaseCode = typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? ` SQLSTATE ${error.code}.` : "";
  console.error(`FAIL membership renewal interface at ${phase}.${databaseCode} Sensitive diagnostics omitted.`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (rolloutEnabled) await db.query("update cueva_private.membership_rollout set enabled=false where singleton");
  await db.end();
}
