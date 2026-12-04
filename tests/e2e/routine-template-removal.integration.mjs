import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function verifyTemplateRemoval({ db, origin, page, pupil, admin, learner }) {
  const templatesUrl = `${origin}/rutinas/plantillas`;
  const endpoint = `${origin}/api/rutinas`;
  const listTitle = "Plantilla para copiar";
  const editorTitle = "Plantilla para editar";
  const copiedText = "Preparación sintética de movilidad";
  const listId = randomUUID();
  const editorId = randomUUID();
  const studentId = randomUUID();
  for (const [id, title] of [[listId, listTitle], [editorId, editorTitle]]) {
    const created = await admin.client.rpc("cueva_routine_text_write", { p_kind: "template", p_id: id,
      p_revision: 0, p_content: "", p_title: title, p_operation: randomUUID(), p_plan: null,
      p_format: "text", p_text_content: copiedText, p_mentions: [] });
    assert.ifError(created.error);
    assert.equal(created.data.revision, 1);
  }
  await db.query(`insert into public.cueva_students(id,first_name,last_name,email,joined_on)
    values($1,'Copia','Sintética',$2,current_date)`, [studentId, `${studentId}@example.test`]);

  const picker = await page.context().newPage();
  const stale = await page.context().newPage();
  const removeButton = (scope = page) => scope.getByRole("button", { name: "Eliminar plantilla", exact: true });
  const confirmation = title => page.getByRole("dialog", { name: `Eliminar plantilla: ${title}` });
  const row = title => page.getByRole("listitem").filter({ hasText: title });
  const open = async (scope, title) => {
    await removeButton(scope).click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    const dialog = confirmation(title);
    await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
    return dialog;
  };
  let release = () => {};
  try {
    await picker.goto(`${origin}/rutinas?alumno=${studentId}`);
    const summary = picker.getByText("Usar plantilla", { exact: true });
    await summary.click();
    const select = picker.getByRole("combobox", { name: "Plantilla" });
    await select.selectOption(listId);
    await picker.getByRole("button", { name: "Copiar al borrador" }).click();
    await expect(picker.getByText("Borrador guardado", { exact: true })).toBeVisible();
    const copiedDraft = picker.getByRole("textbox", { name: "Rutina en texto libre" });
    await expect(copiedDraft).toHaveValue(copiedText);
    await summary.click();
    await select.selectOption(listId);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(templatesUrl);
    await expect(row(listTitle).getByRole("link", { name: "Abrir plantilla" })).toBeVisible();
    await expect(removeButton(row(listTitle))).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.MIGRATION_EVIDENCE) await page.screenshot({
      path: join(process.env.MIGRATION_EVIDENCE, "eliminar-listado-plantillas-escritorio.png"),
      style: "nextjs-portal { display: none; }",
    });

    let dialog = await open(row(listTitle), listTitle);
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(removeButton(row(listTitle))).toBeFocused();
    await page.reload();
    await expect(row(listTitle)).toBeVisible();

    const request = { kind: "template", id: listId, publication: null, revision: 1, operation: randomUUID() };
    const postHeaders = { origin };
    const denied = await pupil.request.delete(endpoint, { headers: postHeaders, data: request });
    assert.equal(denied.status(), 403);
    const forbidden = await learner.client.rpc("cueva_routine_template_retire", {
      p_template: listId, p_revision: 1, p_operation: request.operation,
    });
    assert.equal(forbidden.error?.code, "42501");
    const conflict = await page.request.delete(endpoint, { headers: postHeaders, data: { ...request, revision: 2 } });
    assert.equal(conflict.status(), 409);

    await stale.goto(`${templatesUrl}?id=${listId}`);
    let requestArrived = false;
    const held = new Promise(resolve => { release = resolve; });
    await stale.route(endpoint, async route => {
      if (route.request().method() !== "POST") return route.continue();
      requestArrived = true;
      await held;
      await route.continue();
    });
    await stale.getByLabel("Título de la plantilla").fill("Edición atrasada");
    await expect.poll(() => requestArrived).toBe(true);

    const attempts = [];
    await page.route(endpoint, async route => {
      if (route.request().method() !== "DELETE") return route.continue();
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 1) return route.fulfill({ status: 503, json: { message: "No pudimos confirmar la eliminación. Podés reintentar." } });
      return route.continue();
    });
    dialog = await open(row(listTitle), listTitle);
    await removeButton(dialog).click();
    await expect(dialog.getByRole("alert")).toContainText("Podés reintentar");
    await removeButton(dialog).click();
    await expect(row(listTitle)).toHaveCount(0);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    await page.unroute(endpoint);
    await page.reload();
    await expect(row(listTitle)).toHaveCount(0);
    const replay = await page.request.delete(endpoint, { headers: postHeaders, data: attempts[1] });
    assert.equal(replay.status(), 200);

    const late = stale.waitForResponse(response => response.url() === endpoint && response.request().method() === "POST");
    release();
    assert.equal((await late).status(), 409);
    const staleEditor = stale.getByRole("region", { name: "Editor de plantilla" });
    await expect(staleEditor.getByRole("alert")).toContainText("Esta plantilla fue eliminada");
    await expect(stale.getByLabel("Título de la plantilla")).toHaveValue("Edición atrasada");
    const comparison = stale.waitForResponse(response => response.url() === `${endpoint}?id=${listId}&kind=template`);
    await stale.getByRole("button", { name: "Comparar versión guardada" }).click();
    await comparison;
    await expect(stale.getByRole("button", { name: "Guardar mi borrador sobre esta revisión" })).toHaveCount(0);
    const recreate = await admin.client.rpc("cueva_routine_write", { p_kind: "template", p_id: listId,
      p_revision: 0, p_content: "", p_title: listTitle, p_operation: randomUUID(), p_plan: null });
    assert.equal(recreate.error?.code, "PT409");
    const { rows: [stored] } = await db.query(`select
      (select count(*)::int from public.cueva_routine_templates where id=$1) as templates,
      (select count(*)::int from public.cueva_routine_text_drafts where kind='template' and owner_id=$1) as template_documents,
      (select text_content from public.cueva_routine_text_drafts where kind='draft' and owner_id=$2) as copied`, [listId, studentId]);
    assert.deepEqual(stored, { templates: 0, template_documents: 0, copied: copiedText });
    await picker.getByRole("button", { name: "Copiar al borrador" }).click();
    await expect(picker.getByRole("region", { name: "Editor de rutina" }).getByRole("alert"))
      .toContainText("La plantilla cambió o fue eliminada");
    await picker.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect(select).toBeEnabled();
    await expect(select.locator(`option[value="${listId}"]`)).toHaveCount(0);
    await expect(select.locator(`option[value="${editorId}"]`)).toHaveCount(1);
    await expect(copiedDraft).toHaveValue(copiedText);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await row(editorTitle).getByRole("link", { name: "Abrir plantilla" }).click();
    const editor = page.getByRole("region", { name: "Editor de plantilla" });
    dialog = await open(editor, editorTitle);
    await page.keyboard.press("Escape");
    await expect(removeButton(editor)).toBeFocused();
    await page.reload();
    await expect(editor.getByLabel("Título de la plantilla")).toHaveValue(editorTitle);
    await page.route(endpoint, route => route.request().method() === "POST" ? route.fulfill({ status: 503,
      json: { message: "No se pudo guardar. Tu texto sigue en el editor; reintentá sin cerrar esta página." },
    }) : route.continue());
    const updatedTitle = "Plantilla editada tras reintentar";
    await editor.getByLabel("Título de la plantilla").fill(updatedTitle);
    await expect(editor.getByRole("alert")).toContainText("No se pudo guardar");
    await expect(editor.getByLabel("Título de la plantilla")).toHaveValue(updatedTitle);
    await page.unroute(endpoint);
    await editor.getByRole("button", { name: "Reintentar guardado" }).click();
    await expect(editor.getByText("Borrador guardado", { exact: true })).toBeVisible();
    dialog = await open(editor, updatedTitle);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await removeButton(dialog).click();
    await expect(page).toHaveURL(templatesUrl);
    await page.reload();
    await expect(row(updatedTitle)).toHaveCount(0);
    console.log("PASS template removal: list and editor, cancel and reload, safe retry, permission and revision checks, stale autosave denied and copied routine preserved.");
  } finally {
    release();
    await Promise.all([stale.close(), picker.close()]);
  }
}
