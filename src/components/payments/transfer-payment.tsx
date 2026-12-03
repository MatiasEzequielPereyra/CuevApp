"use client";

import { useEffect, useRef, useState } from "react";
import { transferFingerprint, type TransferQuote } from "@/lib/payments/transfer";
import { TransferFields } from "./transfer-fields";

const intentLifetime = 2 * 60 * 60 * 1000;
const mercadoPago = "https://www.mercadopago.com.ar/";

export async function freshTransferQuote(): Promise<TransferQuote | null> {
  const response = await fetch("/api/transferencia", { cache: "no-store" });
  return response.ok ? await response.json() as TransferQuote : null;
}

function reviewedFingerprint(storageKey: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (typeof saved?.fingerprint === "string" && Number.isFinite(saved.started)
      && saved.started <= Date.now() && Date.now() - saved.started <= intentLifetime) return saved.fingerprint as string;
  } catch { /* The manual flow works with storage disabled. */ }
  return null;
}

export function TransferPayment({ owner, onReceipt, onSharedFile }: {
  owner: string;
  onReceipt: (quote: TransferQuote) => void;
  onSharedFile: (file: File, quote: TransferQuote) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const payButton = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const storageKey = `cueva:transfer:${owner}`;
  const reviewed = useRef<string | null>(null);
  const [quote, setQuote] = useState<TransferQuote | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const consumeSharedFile = useRef(onSharedFile);
  useEffect(() => { consumeSharedFile.current = onSharedFile; }, [onSharedFile]);

  useEffect(() => {
    let live = true;
    async function restoreShare() {
      const hash = location.hash;
      const share = /^#comprobante=([0-9a-f-]{36})$/.exec(hash)?.[1];
      if (!share && hash !== "#comprobante-no-disponible") return;
      history.replaceState(history.state, "", location.pathname + location.search);
      let current: TransferQuote | null = null;
      try { current = await freshTransferQuote(); } catch { /* Offer the system picker. */ }
      const controller = navigator.serviceWorker?.controller;
      if (!live) return;
      if (!share || !controller || !current || current.owner !== owner) {
        setMessage("No pudimos recuperar el archivo compartido. Podés cargarlo desde Archivos o Galería.");
        return;
      }
      const saved = reviewedFingerprint(storageKey);
      if (saved && saved !== transferFingerprint(current)) {
        setMessage("Cambió la cuota o el destino. Revisá los datos antes de cargar el comprobante.");
        return;
      }
      const channel = new MessageChannel();
      const timer = window.setTimeout(() => {
        channel.port1.close();
        if (live) setMessage("El archivo compartido ya no está disponible. Elegilo desde Archivos o Galería.");
      }, 2500);
      channel.port1.onmessage = event => {
        window.clearTimeout(timer);
        channel.port1.close();
        if (!live) return;
        if (event.data instanceof File) consumeSharedFile.current(event.data, current);
        else setMessage("La cuota o la cuenta cambió. Elegí el comprobante desde Archivos o Galería.");
      };
      controller.postMessage({ type: "cueva-receipt", share }, [channel.port2]);
    }
    void restoreShare();
    return () => { live = false; };
  }, [owner, storageKey]);

  async function checkQuote(action: "show" | "receipt") {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setMessage("");
    try {
      const current = await freshTransferQuote();
      if (!current || current.owner !== owner) {
        setMessage("La cuenta o la cuota cambió. Volvé a abrir Mi Membresía.");
        return;
      }
      const saved = reviewed.current ?? reviewedFingerprint(storageKey);
      const changed = saved && saved !== transferFingerprint(current);
      if (changed) {
        setMessage("Cambió la cuota, el importe o el destino. Revisá los datos actualizados antes de cargar el comprobante.");
        if (action === "receipt") return;
      }
      if (action === "receipt") onReceipt(current);
      else {
        setQuote(current);
        dialog.current?.showModal();
      }
    } catch {
      setMessage("No pudimos consultar los datos vigentes. Volvé a intentar con conexión.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function rememberDetails(current: TransferQuote) {
    const fingerprint = transferFingerprint(current);
    reviewed.current = fingerprint;
    try { localStorage.setItem(storageKey, JSON.stringify({ started: Date.now(), fingerprint })); }
    catch { /* Keep the comparison for this open page. */ }
  }

  return <>
    <div className="transfer-actions">
      <button ref={payButton} className="transfer-primary" type="button" aria-haspopup="dialog"
        disabled={pending} onClick={() => void checkQuote("show")}>Pagar</button>
      <button className="transfer-secondary" type="button" disabled={pending}
        onClick={() => void checkQuote("receipt")}>Ya transferí · Cargar comprobante</button>
    </div>
    <p className="transfer-feedback" role="status">{message}</p>
    <dialog ref={dialog} className="transfer-dialog" aria-labelledby="transfer-title" onClose={() => {
      if (dialog.current?.open) return;
      setQuote(null);
      payButton.current?.focus();
    }}>
      <header className="transfer-dialog-header">
        <h2 id="transfer-title">Pagar mi cuota</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Cerrar</button>
      </header>
      {quote && <>
        <p>Podés transferir desde la app de tu banco o billetera.</p>
        <p className="transfer-feedback" role="status">{message}</p>
        <details className="transfer-upload" onToggle={event => {
          if (event.currentTarget.open && dialog.current?.open) rememberDetails(quote);
        }}>
          <summary>Ver datos para transferir</summary>
          <div className="transfer-bank-details">
            <TransferFields key={`${quote.destination.version}:${quote.cents}`} destination={quote.destination}
              amount={`${BigInt(quote.cents) / 100n},${String(BigInt(quote.cents) % 100n).padStart(2, "0")}`}/>
            <p className="student-note">Abrí la app de tu banco o billetera, pegá el alias y revisá el titular y el importe antes de confirmar.</p>
            <a className="transfer-secondary" href={mercadoPago} target="_blank" rel="noopener noreferrer">Abrir sitio web de Mercado Pago</a>
            <p>Si el sitio no abre, usá la app de tu banco con los mismos datos.</p>
          </div>
        </details>
      </>}
    </dialog>
  </>;
}
