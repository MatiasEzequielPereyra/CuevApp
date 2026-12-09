import { inviteStudent } from "@/lib/student-invitation/server";
import { cookies } from "next/headers";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { clearProductSession, emailChangeCookie, emailChangeMaxAge, localFetch, pendingUserClient, productConfig, serviceClient, signEmailChange, userClient } from "@/lib/product-auth/server";
import { hasSessionCookie } from "@/lib/product-auth/session-cookies";

export const dynamic = "force-dynamic";
const fail = (status: number) => new Response("No se pudo completar la solicitud", { status, headers: { "Cache-Control": "no-store" } });
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
const authUnavailable = (error: { status?: number; name?: string }) =>
  error.name === "AuthRetryableFetchError" || error.status === 0 || error.status === 429 || (error.status ?? 0) >= 500;

export async function POST(req: Request, { params }: { params: Promise<{operation: string}> }) {
  const cfg = productConfig();
  if (!cfg) return fail(404);
  if (req.headers.get("origin") !== cfg.origin) return fail(403);
  const { operation } = await params;
  if (operation === "sesion") {
    const status = (code: number) => new Response(null, { status: code, headers: { "Cache-Control": "private, no-store" } });
    if (!hasSessionCookie((await cookies()).getAll(), cfg.url)) return status(401);
    try {
      const auth = await userClient();
      const { data: { user }, error } = await auth.auth.getUser();
      if (error) return status(authUnavailable(error) ? 503 : 401);
      if (!user) return status(401);
      const profile = await auth.from("cueva_profiles").select("role").eq("user_id", user.id).maybeSingle();
      if (profile.error) return status(503);
      return status(profile.data?.role === "admin" || profile.data?.role === "alumno" ? 204 : 403);
    } catch { return status(503); }
  }
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)(?:\s*;|\s*$)/i.test(contentType)) return fail(415);
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 8192)) return fail(413);
  const reader = req.body?.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    try { while (true) { const { done, value } = await reader.read(); if (done) break; total += value.byteLength; if (total > 8192) { await reader.cancel().catch(() => {}); return fail(413); } chunks.push(value); } }
    catch { return fail(400); } finally { reader.releaseLock(); }
  }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let form: FormData;
  try { form = await new Request(req.url, { method: "POST", headers: { "content-type": contentType }, body: bytes }).formData(); } catch { return fail(400); }
  if (operation === "owner-invitacion") {
    if (!cfg.ownerTest || !cfg.expectedOwner) return fail(404);
    const accessToken = String(form.get("access_token") ?? ""), refreshToken = String(form.get("refresh_token") ?? "");
    const nonce = String(form.get("nonce") ?? ""), gen = form.get("generation");
    if (form.get("type") !== "invite" || gen !== "1" || !/^[0-9a-f]{64}$/i.test(nonce) || !accessToken || accessToken.length > 4096 || !refreshToken || refreshToken.length > 1024) return fail(400);
    try {
      const service = serviceClient();
      const nonceHash = createHash("sha256").update(nonce).digest("hex");
      const preflight = await service.rpc("cueva_preflight", { p_generation: 1, p_nonce_hash: nonceHash });
      if (preflight.error || preflight.data !== true) return fail(409);
      // Verify this exact JWT with Auth before reading its authentication method.
      // The service client is stateless: rejected tokens never become SSR cookies.
      const verified = await service.auth.getUser(accessToken);
      if (verified.error || !verified.data.user || verified.data.user.email?.toLowerCase() !== cfg.expectedOwner) return fail(401);
      let claims: { sub?: unknown; session_id?: unknown; amr?: unknown };
      try { claims = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString()); } catch { return fail(401); }
      if (claims.sub !== verified.data.user.id || !uuid(claims.session_id) || !Array.isArray(claims.amr) || claims.amr.length !== 1 || claims.amr[0]?.method !== "otp") return fail(401);
      const pending = await pendingUserClient();
      const established = await pending.auth.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      // Reject a refreshed/different JWT; never bind the incoming SID while saving
      // a different normalized SDK session. No pending cookies have been published.
      if (established.error || established.data.user?.id !== verified.data.user.id || established.data.user.email?.toLowerCase() !== cfg.expectedOwner || established.data.session?.access_token !== accessToken) return fail(401);
      const bound = await service.rpc("cueva_bind_session", { p_user: verified.data.user.id, p_generation: 1, p_session: claims.session_id, p_nonce_hash: nonceHash });
      if (bound.error) return fail(503);
      if (bound.data !== true) return fail(409);
      pending.commit();
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    } catch { return fail(503); }
  }
  if (operation === "registrarse") {
    if (!cfg.selfRegistrationEnabled || cfg.ownerOnly) return fail(404);
    const first = String(form.get("first_name") ?? "").trim();
    const last = String(form.get("last_name") ?? "").trim();
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const password = String(form.get("password") ?? "");
    const confirmation = String(form.get("confirm_password") ?? "");
    if (!first || first.length > 80 || !last || last.length > 80
      || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || password.length < 8 || password.length > 1024 || password !== confirmation) return fail(400);
    try {
      // Never use service_role for public sign-ups. Auth must send its own
      // confirmation email; a provider configured for auto-confirm is refused.
      const signup = createClient(cfg.url, cfg.key, {
        ...(cfg.local ? { global: { fetch: localFetch(cfg) } } : {}),
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const result = await signup.auth.signUp({
        email, password,
        options: {
          emailRedirectTo: new URL("/confirmar-registro", cfg.origin).href,
          data: { first_name: first, last_name: last, full_name: `${first} ${last}` },
        },
      });
      if (result.error && result.error.code !== "user_already_exists") return fail(503);
      if (result.data?.session) return fail(503);
      // Do not reveal whether Auth already knows this email.
      return NextResponse.redirect(new URL("/registrarse?estado=enviado", cfg.origin), {
        status: 303, headers: { "Cache-Control": "no-store" },
      });
    } catch { return fail(503); }
  }
  if (operation === "recuperar" || operation === "restablecer") {
    if (cfg.ownerOnly) return fail(404);
    const json = (body: object, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    if (operation === "recuperar") {
      const email = String(form.get("email") ?? "").trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400);
      try {
        const publicAuth = createClient(cfg.url, cfg.key, {
          ...(cfg.local ? { global: { fetch: localFetch(cfg) } } : {}),
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        await publicAuth.auth.resetPasswordForEmail(email, { redirectTo: new URL("/recuperar-contrasena", cfg.origin).href });
      } catch { /* Same acknowledgement for unknown accounts, rate limits and SMTP failures. */ }
      // No identity lookup, service role, gate mutation or claim of delivery.
      return json({ ok: true }, 202);
    }
    const token = String(form.get("token_hash") ?? "");
    const password = String(form.get("password") ?? "");
    if (!/^[a-zA-Z0-9_-]{24,256}$/.test(token)) return json({ error: "enlace" }, 400);
    if (password.length < 8 || password.length > 1024 || password !== form.get("confirm_password")) return json({ error: "contrasena" }, 400);
    const pending = await pendingUserClient();
    let verified = false;
    try {
      const result = await pending.auth.auth.verifyOtp({ token_hash: token, type: "recovery" });
      verified = !result.error && !!result.data.session;
      if (result.error || !result.data.session || !result.data.user?.email_confirmed_at) return json({ error: "enlace" }, 400);
      const user = await pending.auth.auth.getUser();
      if (user.error || user.data.user?.id !== result.data.user.id) return json({ error: "enlace" }, 400);
      // RLS checks the existing session gate. Pending/locked accounts stay pending;
      // recovery cannot create a profile, activate an invitation or change roles.
      const own = await pending.auth.from("cueva_profiles").select("role").eq("user_id", user.data.user.id).maybeSingle();
      if (own.error || (own.data?.role !== "admin" && own.data?.role !== "alumno")) return json({ error: "cuenta" }, 403);
      const changed = await pending.auth.auth.updateUser({ password });
      if (changed.error || changed.data.user?.id !== user.data.user.id) return json({ error: "actualizacion" }, 503);
      return json({ ok: true }, 200);
    } catch { return json({ error: "actualizacion" }, 503); }
    finally {
      // Never publish recovery-session cookies, including on partial failure.
      if (verified) await pending.auth.auth.signOut({ scope: "local" }).catch(() => {});
    }
  }
  const redirect = (path: string) => NextResponse.redirect(new URL(path, cfg.origin), { status: 303, headers: { "Cache-Control": "no-store" } });
  if (operation === "ingresar") {
    const remembered = form.get("remember") === "1";
    const document = req.headers.get("sec-fetch-mode") === "navigate" || /\btext\/html\b/i.test(req.headers.get("accept") ?? "");
    const rejected = (unavailable: boolean) => document
      ? redirect(`/ingresar?estado=${unavailable ? "no-disponible" : "credenciales"}${remembered ? "" : "&sesion=temporal"}`)
      : fail(unavailable ? 503 : 401);
    try {
      const pending = await pendingUserClient();
      const { data, error } = await pending.auth.auth.signInWithPassword({ email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") });
      if (error || !data.session) return rejected(!!error && authUnavailable(error));
      pending.commit(remembered ? "remembered" : "session");
      return redirect("/cuenta");
    } catch { return rejected(true); }
  }
  if (operation === "salir") {
    let confirmed = false;
    try {
      const auth = await userClient();
      const { error } = await auth.auth.signOut({ scope: "local" });
      confirmed = !error;
    } catch { /* Clear this device even if Auth cannot confirm the revocation. */ }
    await clearProductSession(cfg);
    return redirect(confirmed ? "/ingresar" : "/ingresar?estado=cierre-local");
  }
  const auth = await userClient();
  if (operation === "cambiar-correo") {
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400);
    const current = await auth.auth.getUser();
    if (current.error || !current.data.user) return fail(401);
    const own = await auth.from("cueva_profiles").select("role").maybeSingle();
    if (own.error || own.data?.role !== "alumno") return fail(403);
    if (email === current.data.user.email?.trim().toLowerCase()) return redirect("/mi-perfil?correo=igual");
    const changed = await auth.auth.updateUser({ email }, {
      emailRedirectTo: new URL("/mi-perfil?correo=confirmado", cfg.origin).href,
    });
    if (changed.error || changed.data.user?.id !== current.data.user.id) return fail(503);
    const response = redirect("/mi-perfil?correo=pendiente");
    response.cookies.set(emailChangeCookie, signEmailChange(cfg.serviceKey, current.data.user.id, email), {
      httpOnly: true, secure: !cfg.local, sameSite: "lax", path: "/mi-perfil", maxAge: emailChangeMaxAge,
    });
    return response;
  }
  if (operation === "cambiar-contrasena") {
    const currentPassword = String(form.get("current_password") ?? "");
    const newPassword = String(form.get("new_password") ?? "");
    const confirmation = String(form.get("confirm_password") ?? "");
    if (!currentPassword || currentPassword.length > 1024 || newPassword.length < 8 || newPassword.length > 1024
      || confirmation !== newPassword || currentPassword === newPassword) return fail(400);

    const current = await auth.auth.getUser();
    if (current.error || !current.data.user?.email) return fail(401);
    const own = await auth.from("cueva_profiles").select("role").maybeSingle();
    if (own.error || (own.data?.role !== "admin" && own.data?.role !== "alumno")) return fail(403);

    let verifiedUserId: string | undefined;
    try {
      const verifier = createClient(cfg.url, cfg.key, {
        ...(cfg.local ? { global: { fetch: localFetch(cfg) } } : {}),
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const verified = await verifier.auth.signInWithPassword({ email: current.data.user.email, password: currentPassword });
      verifiedUserId = verified.data.user?.id;
      if (verified.error || verifiedUserId !== current.data.user.id || !verified.data.session) return fail(401);
      const established = await auth.auth.setSession({
        access_token: verified.data.session.access_token,
        refresh_token: verified.data.session.refresh_token,
      });
      if (established.error || established.data.user?.id !== current.data.user.id) return fail(401);
    } catch {
      return fail(503);
    }

    const changed = await auth.auth.updateUser({ password: newPassword });
    if (changed.error || changed.data.user?.id !== current.data.user.id) return fail(503);
    return redirect(own.data.role === "admin" ? "/mi-cuenta?contrasena=actualizada" : "/mi-perfil?contrasena=actualizada");
  }
  const service = serviceClient();
  if (operation === "admin-invitar" || operation === "admin-recuperar") {
    if (cfg.ownerOnly) return fail(503);
    const current = await auth.auth.getUser();
    if (current.error || !current.data.user) return fail(401);
    const own = await auth.from("cueva_profiles").select("role").maybeSingle();
    if (own.error || own.data?.role !== "admin") return fail(403);
    const nonce = randomBytes(32).toString("hex"), nonceHash = createHash("sha256").update(nonce).digest("hex");
    if (operation === "admin-invitar") {
      const email = String(form.get("email") ?? "").trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400);
      const student = await auth.from("cueva_students").select("id").eq("email",email).maybeSingle();
      if(student.error)return fail(503);
      if(!student.data)return new Response("Primero registrá la ficha del alumno para enviar su invitación.",{status:409,headers:{"Cache-Control":"no-store"}});
      await inviteStudent(auth,student.data.id);
      return redirect(`/alumnos?id=${student.data.id}`);
    }
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400);
    const student = await auth.from("cueva_students").select("id").eq("email", email).maybeSingle();
    if (student.error) return fail(503);
    if (!student.data?.id) return fail(404);
    const invitation = await auth.from("cueva_student_invitations").select("user_id").eq("student_id", student.data.id).maybeSingle();
    if (invitation.error) return fail(503);
    const target = invitation.data?.user_id;
    if (!target || !uuid(target)) return fail(404);
    const targetProfile = await service.from("cueva_profiles").select("role").eq("user_id", target).maybeSingle();
    if (targetProfile.error || targetProfile.data?.role !== "alumno") return fail(403);
    const op = randomUUID();
    const begin = await service.rpc("cueva_begin_operation", { p_user: target, p_operation: op, p_kind: "reset", p_session: null });
    if (begin.error || typeof begin.data !== "number") return fail(409);
    const prepared = await service.rpc("cueva_prepare_recovery", { p_user: target, p_operation: op, p_generation: begin.data, p_nonce_hash: nonceHash });
    if (prepared.error || prepared.data !== true) return fail(503);
    const targetUser = await service.auth.admin.getUserById(target);
    if (targetUser.error || !targetUser.data.user?.email) return fail(503);
    const url = new URL("/aceptar-invitacion", cfg.origin);
    url.search = new URLSearchParams({ nonce, generation: String(begin.data), type: "recovery" }).toString();
    const sent = await auth.auth.resetPasswordForEmail(targetUser.data.user.email, { redirectTo: url.href });
    if (sent.error) return fail(503);
    const done = await service.rpc("cueva_finish_operation", { p_user: target, p_operation: op, p_generation: begin.data, p_session: null });
    return done.error || done.data !== true ? fail(503) : redirect(`/alumnos?id=${student.data.id}&recuperacion=enviada`);
  }
  if (operation === "invitacion") {
    if (cfg.ownerOnly) return fail(404);
    const token = String(form.get("token") ?? ""), nonce = String(form.get("nonce") ?? ""), gen = String(form.get("generation") ?? ""), type = form.get("type");
    if (!/^[0-9a-f]{64}$/i.test(nonce) || !/^[1-9]\d{0,14}$/.test(gen) || (type !== "invite" && type !== "recovery")) return fail(400);
    const nonceHash = createHash("sha256").update(nonce).digest("hex");
    const preflight = await service.rpc("cueva_preflight", { p_generation: Number(gen), p_nonce_hash: nonceHash });
    if (preflight.error || preflight.data !== true) return new Response("El enlace aún no está disponible o venció. Volvé al correo y probá nuevamente en unos minutos.", { status: 409, headers: { "Cache-Control": "no-store" } });
    const verified = await auth.auth.verifyOtp({ token_hash: token, type });
    if (verified.error || !verified.data.user || !verified.data.session) return fail(400);
    let claims: { sub?: string; session_id?: string };
    try { claims = JSON.parse(Buffer.from(verified.data.session.access_token.split(".")[1] ?? "", "base64url").toString()); } catch { return fail(400); }
    if (claims.sub !== verified.data.user.id || !uuid(claims.session_id)) return fail(400);
    const bound = await service.rpc("cueva_bind_session", { p_user: verified.data.user.id, p_generation: Number(gen), p_session: claims.session_id, p_nonce_hash: nonceHash });
    if (bound.error || bound.data !== true) { await auth.auth.signOut(); return fail(400); }
    return redirect("/crear-contrasena");
  }
  if (operation !== "contrasena") return fail(404);
  const password = String(form.get("password") ?? "");
  if (password.length < 8 || password.length > 1024) return fail(400);
  const userResult = await auth.auth.getUser(), session = await auth.auth.getSession();
  const token = session.data.session?.access_token, user = userResult.data.user;
  if (userResult.error || !user || !token) return fail(401);
  let claims: { sub?: string; session_id?: string };
  try { claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()); } catch { return fail(401); }
  if (claims.sub !== user.id || !uuid(claims.session_id)) return fail(401);
  const op = randomUUID();
  const begin = await service.rpc("cueva_begin_operation", { p_user: user.id, p_operation: op, p_kind: "activate", p_session: claims.session_id });
  if (begin.error || typeof begin.data !== "number") return fail(409);
  // Any failure after acquisition is deliberately left locked for trusted recovery.
  const changed = await auth.auth.updateUser({ password });
  if (changed.error || changed.data.user?.id !== user.id) return fail(503);
  const again = await auth.auth.getUser();
  if (again.error || again.data.user?.id !== user.id) return fail(503);
  const done = await service.rpc("cueva_finish_operation", { p_user: user.id, p_operation: op, p_generation: begin.data, p_session: claims.session_id });
  return done.error || done.data !== true ? fail(503) : redirect("/cuenta");
}
