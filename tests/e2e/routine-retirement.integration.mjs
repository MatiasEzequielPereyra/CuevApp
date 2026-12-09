import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function verifyRoutineRetirement({ db, origin, page, pupil, admin, learner, studentId, exerciseId }) {
  const capture = async (target, name) => {
    assert.equal(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.MIGRATION_EVIDENCE) await target.screenshot({
      path: join(process.env.MIGRATION_EVIDENCE, `rutinas-ux-${name}.png`),
      style: "nextjs-portal { display: none; }",
    });
  };
  const openDelete = target => target.getByRole("button", { name: "Eliminar rutina", exact: true });
  const editor = target => target.getByRole("region", { name: "Editor de rutina" });
  const textarea = target => editor(target).getByRole("textbox", { name: "Rutina en texto libre" });
  const showConfirmation = async (target, name, row = target) => {
    const trigger = openDelete(row);
    await trigger.focus();
    await trigger.press("Enter");
    const dialog = target.getByRole("dialog", { name: `Eliminar rutina de ${name}` });
    await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
    await expect(target.getByRole("dialog")).toHaveCount(1);
    return dialog;
  };

  const draftOnly = randomUUID();
  await db.query(`insert into public.cueva_students(id,first_name,last_name,email,joined_on)
    values($1,'Caso','Borrador',$2,current_date)`, [draftOnly, `${draftOnly}@example.test`]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(origin + "/rutinas");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const newRoutine = page.getByRole("link", { name: "Nueva rutina", exact: true });
  await expect(newRoutine).toHaveCSS("text-decoration-line", "none");
  await newRoutine.focus();
  await newRoutine.press("Enter");
  await expect(page.getByRole("heading", { name: "Nueva rutina" })).toBeVisible();
  const draftRow = page.getByRole("listitem").filter({ hasText: "Caso Borrador" });
  await draftRow.getByRole("link", { name: "Crear rutina" }).click();
  await editor(page).getByRole("button", { name: "Texto libre" }).click();
  await textarea(page).fill("Borrador sintético");
  await expect(editor(page).getByText("Borrador guardado", { exact: true })).toBeVisible();
  let dialog = await showConfirmation(page, "Caso Borrador");
  await expect(dialog).toContainText("Se eliminará el borrador");
  await expect(dialog).not.toContainText("Mi rutina");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(openDelete(page)).toBeFocused();
  await expect(page.locator("#routine-free-text")).toHaveValue("Borrador sintético");
  assert.equal((await db.query("select count(*)::int as count from cueva_private.routine_retirements where student_id=$1", [draftOnly])).rows[0].count, 0);

  dialog = await showConfirmation(page, "Caso Borrador");
  const path = origin + "/api/rutinas";
  await page.route(path, route => route.request().method() === "DELETE" ? route.fulfill({
    status: 503, json: { message: "No pudimos confirmar la eliminación. Podés reintentar." },
  }) : route.continue());
  await openDelete(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("Podés reintentar");
  await expect(page.locator("#routine-free-text")).toHaveValue("Borrador sintético");
  assert.equal((await db.query("select content from public.cueva_routine_drafts where student_id=$1", [draftOnly])).rows[0].content, "Borrador sintético");
  await page.unroute(path);
  await openDelete(dialog).click();
  await expect(editor(page).getByText("Rutina eliminada.", { exact: false })).toBeVisible();
  assert.equal((await db.query("select content from public.cueva_routine_drafts where student_id=$1", [draftOnly])).rows[0].content, "");
  await page.getByRole("link", { name: "Volver a Rutinas" }).click();
  const publishedRow = page.getByRole("listitem").filter({ hasText: "Mention Local" });
  await expect(publishedRow).toContainText("Publicada");
  await expect(publishedRow.getByRole("link", { name: "Abrir rutina" })).toHaveCSS("text-decoration-line", "none");
  await capture(page, "listado-escritorio-claro");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await capture(page, "listado-movil-oscuro");
  await publishedRow.getByRole("link", { name: "Abrir rutina" }).click();

  await textarea(page).press("Control+End");
  await page.keyboard.insertText(" Borrador aún sin publicar");
  await expect(editor(page).getByText("Borrador guardado", { exact: true })).toBeVisible();
  await expect(editor(page).getByText("Cambios sin publicar.", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Volver a Rutinas" }).click();
  await expect(openDelete(publishedRow)).toBeVisible();
  await capture(page, "eliminar-listado-rutinas-movil");
  dialog = await showConfirmation(page, "Mention Local", publishedRow);
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(openDelete(publishedRow)).toBeFocused();
  await page.reload();
  await expect(openDelete(publishedRow)).toBeVisible();

  // An uncommitted autosave is held in another tab until the deletion commits.
  const stale = await page.context().newPage();
  await stale.goto(`${origin}/rutinas?alumno=${studentId}`);
  let signalRequest;
  const requestArrived = new Promise(resolve => { signalRequest = resolve; });
  let releaseRequest;
  const released = new Promise(resolve => { releaseRequest = resolve; });
  await stale.route(path, async route => {
    if (route.request().method() !== "POST" || route.request().postDataJSON()?.kind !== "draft") return route.continue();
    signalRequest();
    await released;
    await route.continue();
  });
  const staleText = textarea(stale);
  const previousText = await staleText.inputValue();
  const suffix = " Edición de la pestaña anterior";
  await staleText.press("Control+End");
  await stale.keyboard.insertText(suffix);
  await expect(staleText).toHaveValue(previousText + suffix);
  await requestArrived;
  try {
    const { rows: [before] } = await db.query(`select
      (select revision from public.cueva_routine_drafts where student_id=$1) as revision,
      (select id from public.cueva_routine_publications where student_id=$1 order by draft_revision desc limit 1) as publication,
      (select max(draft_revision) from public.cueva_routine_publications where student_id=$1) as published_revision,
      (select count(*)::int from public.cueva_routine_publications where student_id=$1) as publications,
      (select count(*)::int from public.cueva_workout_entries where student_id=$1) as workouts,
      (select count(*)::int from public.cueva_exercises) as exercises,
      (select count(*)::int from public.cueva_routine_templates) as templates`, [studentId]);
    assert.ok(before.publications > 1 && before.workouts > 0);
    assert.ok(before.revision > before.published_revision, "the unpublished draft has a newer revision than the active publication");
    const deletePayload = { id: studentId, revision: before.revision, publication: before.publication, operation: randomUUID() };
    const unauthenticated = await fetch(path, { method: "DELETE", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(deletePayload) });
    assert.ok([401, 403].includes(unauthenticated.status));
    const denied = await pupil.request.delete(path, { headers: { origin }, data: deletePayload });
    assert.equal(denied.status(), 403);
    const forbidden = await learner.client.rpc("cueva_routine_retire", { p_student: studentId, p_revision: before.revision,
      p_publication: before.publication, p_operation: deletePayload.operation });
    assert.equal(forbidden.error?.code, "42501");

    await page.bringToFront();
    dialog = await showConfirmation(page, "Mention Local", publishedRow);
    await expect(dialog).toContainText("dejará de estar disponible en Mi rutina");
    await capture(page, "eliminar-movil-oscuro");
    let deleteRequests = 0;
    await page.route(path, async route => {
      if (route.request().method() !== "DELETE") return route.continue();
      deleteRequests++;
      const response = await route.fetch();
      await route.fulfill({ response });
    });
    await openDelete(dialog).click({ clickCount: 2 });
    await expect(publishedRow.getByRole("link", { name: "Crear rutina" })).toBeVisible();
    await expect(openDelete(publishedRow)).toHaveCount(0);
    await page.reload();
    await expect(publishedRow).toContainText("Sin rutina");
    assert.equal(deleteRequests, 1);
    await page.unroute(path);

    const oldSave = stale.waitForResponse(response => response.url() === path && response.request().method() === "POST");
    releaseRequest();
    assert.equal((await oldSave).status(), 409);
    await expect(staleText).toHaveValue(previousText + suffix);
    await stale.getByRole("button", { name: "Comparar versión guardada" }).click();
    await expect(stale.getByText("Esta rutina fue eliminada.", { exact: false })).toBeVisible();
    await expect(stale.getByRole("button", { name: "Guardar mi borrador sobre esta revisión" })).toHaveCount(0);

    await pupil.reload();
    await expect(pupil.getByRole("heading", { name: "Tu rutina está en preparación" })).toBeVisible();
    const { data: visible, error } = await learner.client.from("cueva_routine_publications").select("id").eq("student_id", studentId);
    assert.ifError(error);
    assert.deepEqual(visible, []);
    const history = await admin.client.rpc("cueva_workout_history_admin", {
      p_student_id: studentId, p_exercise_id: exerciseId, p_limit: 3, p_offset: 0,
    });
    assert.ifError(history.error);
    assert.ok(history.data.entries.length > 0);
    const { rows: [after] } = await db.query(`select
      (select count(*)::int from public.cueva_routine_publications where student_id=$1) as publications,
      (select count(*)::int from public.cueva_workout_entries where student_id=$1) as workouts,
      (select count(*)::int from public.cueva_exercises) as exercises,
      (select count(*)::int from public.cueva_routine_templates) as templates`, [studentId]);
    assert.deepEqual(after, { publications: before.publications, workouts: before.workouts,
      exercises: before.exercises, templates: before.templates });

    await page.goto(origin + "/alumnos?filtro=activos-sin-rutina&q=Mention");
    await expect(page.getByRole("link", { name: "Local, Mention", exact: true })).toBeVisible();
    await page.goto(`${origin}/rutinas?alumno=${studentId}`);
    await editor(page).getByRole("button", { name: "Texto libre" }).click();
    await expect(textarea(page)).toHaveValue("");
    await textarea(page).fill("Rutina nueva desde cero");
    await expect(editor(page).getByText("Borrador guardado", { exact: true })).toBeVisible();
    await editor(page).getByRole("button", { name: "Publicar rutina" }).click();
    await expect(editor(page).getByText("Rutina publicada.", { exact: true })).toBeVisible();
    await pupil.reload();
    await expect(pupil.getByText("Rutina nueva desde cero", { exact: true })).toBeVisible();
    console.log("PASS routine retirement: cancel, rollback on rejection, draft-only and published retirement, old save rejected, history preserved and fresh publication.");
  } finally {
    releaseRequest();
    await stale.close();
  }
}
