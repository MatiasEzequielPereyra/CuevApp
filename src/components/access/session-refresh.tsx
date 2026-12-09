"use client";

import { useEffect } from "react";

const refreshIntervalMs = 5 * 60_000;
const resumeThrottleMs = 30_000;

export function SessionRefresh() {
  useEffect(() => {
    let lastCheck = Date.now();
    let request: AbortController | undefined;

    async function checkSession() {
      if (request || document.visibilityState !== "visible" || !navigator.onLine
        || Date.now() - lastCheck < resumeThrottleMs) return;
      lastCheck = Date.now();
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetch("/api/acceso/sesion", {
          method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!controller.signal.aborted && (response.status === 401 || response.status === 403)) {
          window.location.replace("/ingresar");
        }
      } catch {
        // Connectivity failures leave the session available for the next check.
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
      }
    }

    function abortCheck() { request?.abort(); }
    const timer = window.setInterval(checkSession, refreshIntervalMs);
    document.addEventListener("visibilitychange", checkSession);
    window.addEventListener("pageshow", checkSession);
    window.addEventListener("online", checkSession);
    window.addEventListener("pagehide", abortCheck);
    return () => {
      abortCheck();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkSession);
      window.removeEventListener("pageshow", checkSession);
      window.removeEventListener("online", checkSession);
      window.removeEventListener("pagehide", abortCheck);
    };
  }, []);

  return null;
}
