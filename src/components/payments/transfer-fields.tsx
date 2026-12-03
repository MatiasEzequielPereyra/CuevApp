"use client";

import { useRef, useState } from "react";
import type { TransferDestination } from "@/lib/payments/transfer";

export function CopyField({ label, value }: { label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  return <div className="transfer-copy">
    <label>{label}<input ref={input} readOnly value={value} onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setMessage(`${label} copiado.`);
      } catch {
        input.current?.focus();
        input.current?.select();
        setMessage("Mantené presionado el campo o usá el comando Copiar.");
      }
    }}>Copiar {label.toLowerCase()}</button>
    <span role="status">{message}</span>
  </div>;
}

export function TransferFields({ destination }: { destination: TransferDestination }) {
  return <>
    <p><strong>Titular</strong> {destination.holder}</p>
    {destination.institution && <p><strong>Entidad</strong> {destination.institution}</p>}
    <CopyField label="Alias" value={destination.alias}/>
    {destination.account && <CopyField label="CBU o CVU" value={destination.account}/>}
  </>;
}
