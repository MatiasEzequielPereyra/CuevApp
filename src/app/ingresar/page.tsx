import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand/brand-mark";
import { ThemePicker } from "@/components/theme/theme-picker";
import { SignInForm } from "@/components/access/sign-in-form";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { hasSessionCookie } from "@/lib/product-auth/session-cookies";
import styles from "@/components/access/access.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Ingresar · CUEVA",
  description: "Ingresá a tu cuenta de CUEVA con tu correo y contraseña.",
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ estado?: string | string[]; sesion?: string | string[] }> }) {
  const cfg = productConfig();
  const enabled = process.env.VERCEL_ENV === "production" && !!cfg;
  if (enabled && hasSessionCookie((await cookies()).getAll(), cfg.url)) {
    const auth = await userClient(true);
    const { data: { user }, error } = await auth.auth.getUser();
    if (!error && user) {
      // The existing own-profile policy also checks the live session and access gate.
      const profile = await auth.from("cueva_profiles").select("role").eq("user_id", user.id).maybeSingle();
      if (!profile.error && (profile.data?.role === "admin" || profile.data?.role === "alumno")) redirect("/cuenta");
    }
  }
  const { estado, sesion } = await searchParams;
  const error = estado === "credenciales" ? "No pudimos ingresar con esos datos. Revisá tu correo y contraseña e intentá de nuevo."
    : estado === "no-disponible" ? "El acceso no está disponible en este momento. Intentá de nuevo más tarde o contactá al gimnasio."
    : estado === "cierre-local" ? "Cerraste sesión en este dispositivo. La revocación en el servidor quedó sin confirmar." : "";
  const canRegister = enabled && cfg?.selfRegistrationEnabled;
  return (
    <div className={styles.page}>
      <a className="skip-link" href="#contenido">Saltar al contenido</a>
      <header className={styles.header}>
        <Link href="/ingresar" className={styles.brandLink} aria-label="CUEVA, inicio"><BrandMark size={44} /><span>EL ESPACIO DE TU ENTRENAMIENTO</span></Link>
        <ThemePicker />
      </header>
      <main className={styles.main} id="contenido" tabIndex={-1}>
        <div className={styles.intro}>
          <div className={styles.emblem}><BrandMark size={280} /></div>
          <p className={styles.kicker}>TU GIMNASIO. TU ESPACIO.</p>
          <h1>Un lugar para<br /><span>seguir avanzando.</span></h1>
          <p className={styles.description}>La misma fuerza de siempre.<br />Ahora, también en tu cuenta.</p>
        </div>
        <section className={styles.card} aria-labelledby="access-title">
          <div className={styles.lock} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></svg></div>
          <p className={styles.kicker}>CUEVA / TU CUENTA</p>
          <h2 id="access-title">Ingresá a tu cuenta</h2>
          <p className={styles.subtitle}>Usá tu correo y tu contraseña para continuar.</p>
          <SignInForm enabled={enabled} remember={sesion !== "temporal"} error={error} />
          <div className={styles.help}>
            {enabled && !cfg?.ownerOnly
              ? <Link href="/recuperar-contrasena">¿Olvidaste tu contraseña?</Link>
              : <p>Contactá al gimnasio para recibir ayuda con tu acceso.</p>}
          </div>
          <p className={styles.invitation}>{canRegister
            ? <>¿Todavía no tenés una cuenta? <Link href="/registrarse">Registrarse</Link></>
            : "¿Es tu primera vez? El gimnasio te indicará cómo acceder a tu cuenta."}</p>
        </section>
      </main>
      <footer className={styles.footer}><span>HECHA PARA EL GIMNASIO.</span><span>CUEVA · Un lugar para avanzar</span></footer>
    </div>
  );
}
