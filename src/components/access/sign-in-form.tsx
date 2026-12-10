"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./access.module.css";

export function SignInForm({ enabled, remember, error }: { enabled: boolean; remember: boolean; error: string }) {
  const inFlight = useRef(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      inFlight.current = false;
      setPending(false);
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    if (!enabled || inFlight.current) {
      event.preventDefault();
      return;
    }
    // Let the browser submit the credentials and observe the document navigation.
    inFlight.current = true;
    setPending(true);
  }

  return (
    <form method="post" action="/api/acceso/ingresar" onSubmit={submit} autoComplete="on" className={styles.form} aria-busy={pending}>
      {!enabled && <p className={styles.notice} id="access-status"><strong>El acceso no está disponible en este entorno.</strong><br />Cuando esté habilitado, el gimnasio te indicará cómo ingresar.</p>}
      <fieldset disabled={!enabled} aria-describedby={!enabled ? "access-status" : undefined}>
        <label htmlFor="access-email">Correo electrónico</label>
        <input id="access-email" name="email" type="email" required autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} placeholder="tu@correo.com" />
        <label htmlFor="access-password">Contraseña</label>
        <input id="access-password" name="password" type="password" required autoComplete="current-password" />
        <label className={styles.remember}>
          <input name="remember" type="checkbox" value="1" autoComplete="off" defaultChecked={remember} />
          Mantener sesión iniciada
        </label>
        <p ref={errorRef} role="alert" tabIndex={-1} className={error ? styles.error : styles.emptyError}>{error}</p>
        <button type="submit" disabled={pending}>{pending ? "Ingresando…" : "Ingresar"}<span aria-hidden="true">→</span></button>
      </fieldset>
      <span className={styles.srOnly} role="status">{pending ? "Estamos procesando tu ingreso." : ""}</span>
    </form>
  );
}
