"use client";

import { useRef, useState } from "react";
import { TransferFields } from "./transfer-fields";
import type { TransferDestination } from "@/lib/payments/transfer";

export function TransferSettings({ initial }: { initial: TransferDestination | null }) {
  const [saved, setSaved] = useState(initial);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  return <section className="transfer-settings" aria-labelledby="transfer-settings-heading">
    <div className="transfer-settings-header">
      <h2 id="transfer-settings-heading">Datos para recibir transferencias</h2>
      <span className="receiving-status" data-enabled={saved?.enabled === true}>
        {saved?.enabled ? "Transferencias habilitadas" : "Transferencias deshabilitadas"}
      </span>
    </div>
    {saved ? <section className="transfer-saved" aria-label="Datos guardados">
      <h3>Datos guardados</h3>
      <TransferFields key={saved.version} destination={saved}/>
    </section> : <p>Todavía no hay datos bancarios guardados.</p>}
    <form className="student-form" method="post" action="/api/transferencia" onSubmit={async event => {
      event.preventDefault();
      if (busy.current) return;
      busy.current = true;
      setPending(true);
      setMessage("");
      const fields = new FormData(event.currentTarget);
      try {
        const response = await fetch("/api/transferencia", { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({
            version: saved?.version ?? 0, holder: fields.get("holder"), alias: fields.get("alias"),
            account: fields.get("account"), institution: fields.get("institution"), enabled: fields.has("enabled"),
          }) });
        const data = await response.json();
        if (response.ok) setSaved(data.destination);
        setMessage(response.ok ? "Datos guardados." : data.message);
      } catch {
        setMessage("No pudimos confirmar el guardado. Recargá para verificar los datos.");
      } finally {
        busy.current = false;
        setPending(false);
      }
    }}>
      <label>Titular<input name="holder" required minLength={2} maxLength={120} defaultValue={initial?.holder}/></label>
      <label>Alias<input name="alias" required minLength={6} maxLength={20} autoCapitalize="none" spellCheck={false} defaultValue={initial?.alias}/></label>
      <label>CBU o CVU (opcional)<input name="account" inputMode="numeric" pattern="[0-9]{22}" maxLength={22} defaultValue={initial?.account ?? ""}/></label>
      <label>Entidad (opcional)<input name="institution" maxLength={100} defaultValue={initial?.institution ?? ""}/></label>
      <label className="transfer-toggle"><input type="checkbox" name="enabled" defaultChecked={initial?.enabled}/> Habilitar transferencias</label>
      <button disabled={pending}>Guardar datos de transferencia</button>
      <p role="status">{message}</p>
    </form>
  </section>;
}
