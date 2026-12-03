"use client";

import { useId, useRef, useState } from "react";
import type { TransferDestination } from "@/lib/payments/transfer";

function CopyField({ label, value }: { label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [message, setMessage] = useState("");
  return <div className="transfer-copy">
    <label htmlFor={id}>{label}</label>
    <button type="button" aria-label={`Copiar ${label.toLowerCase()}`} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setMessage(`${label} copiado.`);
      } catch {
        input.current?.focus();
        input.current?.select();
        setMessage("Mantené presionado el campo o usá el comando Copiar.");
      }
    }}>Copiar</button>
    <input id={id} ref={input} readOnly value={value} onFocus={event => event.currentTarget.select()}/>
    <span role="status">{message}</span>
  </div>;
}

export function TransferFields({ destination, amount }: { destination: TransferDestination; amount?: string }) {
  return <>
    <dl className="transfer-beneficiary">
      <div><dt>Titular</dt><dd>{destination.holder}</dd></div>
      {destination.institution && <div><dt>Entidad</dt><dd>{destination.institution}</dd></div>}
    </dl>
    <CopyField label="Alias" value={destination.alias}/>
    {amount && <CopyField label="Importe en pesos" value={amount}/>}
    {destination.account && <CopyField label="CBU o CVU" value={destination.account}/>}
  </>;
}
