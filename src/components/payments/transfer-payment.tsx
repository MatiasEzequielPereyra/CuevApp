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

export function TransferPayment({ owner, onReceipt, onSharedFile }: {
  owner: string;
  onReceipt: (quote: TransferQuote | null) => void;
  onSharedFile: (file: File, quote: TransferQuote) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const payButton = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const storageKey = `cueva:transfer:${owner}`;
  const [quote, setQuote] = useState<TransferQuote | null>(null);
  const [returning, setReturning] = useState(false);
  const [bank, setBank] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const startedQuote = useRef<TransferQuote | null>(null);

  const consumeSharedFile = useRef(onSharedFile);
  useEffect(() => { consumeSharedFile.current = onSharedFile; }, [onSharedFile]);

  useEffect(() => {
    let live = true;
    async function restore() {
      const hash = location.hash;
      const share = /^#comprobante=([0-9a-f-]{36})$/.exec(hash)?.[1];
      if (share || hash === "#comprobante-no-disponible") {
        history.replaceState(history.state, "", location.pathname + location.search);
        let current: TransferQuote | null = null;
        try { current = await freshTransferQuote(); } catch { /* Offer the system picker. */ }
        const controller = navigator.serviceWorker?.controller;
        if (!live) return;
        if (!share || !controller || !current || current.owner !== owner) {
          setMessage("No pudimos recuperar el archivo compartido. Podés cargarlo desde Archivos o Galería.");
          return;
        }
        const fingerprint = transferFingerprint(current);
        try {
          const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
          if (saved && Date.now() - saved.started <= intentLifetime && saved.fingerprint !== fingerprint) {
            setMessage("Cambió la cuota o el destino. Verificá el comprobante antes de cargarlo manualmente.");
            return;
          }
        } catch { /* The authenticated quote still binds the draft. */ }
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
        return;
      }
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (!Number.isFinite(saved.started) || saved.started > Date.now() || Date.now() - saved.started > intentLifetime) {
          localStorage.removeItem(storageKey);
          return;
        }
        const current = await freshTransferQuote();
        if (!live) return;
        if (!current || current.owner !== owner || transferFingerprint(current) !== saved.fingerprint) {
          localStorage.removeItem(storageKey);
          setReturning(false);
          setMessage("Cambió la cuota o el destino. Si ya transferiste, revisá el comprobante antes de cargarlo.");
        } else {
          startedQuote.current = current;
          setReturning(true);
        }
      } catch { /* The manual flow works with storage disabled or offline. */ }
    }
    void restore();
    return () => { live = false; };
  }, [owner, storageKey]);

  function clearContinuation() {
    try { localStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ }
    startedQuote.current = null;
    setReturning(false);
  }

  function forget() {
    clearContinuation();
    setQuote(null);
    dialog.current?.close();
  }

  async function open() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setMessage("");
    try {
      const current = await freshTransferQuote();
      if (!current || current.owner !== owner) {
        forget();
        setMessage("El pago ya no está disponible. Actualizá Mi Membresía.");
        return;
      }
      if (startedQuote.current && transferFingerprint(startedQuote.current) !== transferFingerprint(current)) {
        clearContinuation();
        setMessage("El importe o el destino cambió. El recorrido anterior terminó. Revisá los datos actualizados.");
      }
      setQuote(current);
      setBank(false);
      dialog.current?.showModal();
    } catch {
      setMessage("No pudimos consultar los datos actuales. Volvé a intentar con conexión.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function remember(current: TransferQuote) {
    startedQuote.current = current;
    try { localStorage.setItem(storageKey, JSON.stringify({ started: Date.now(), fingerprint: transferFingerprint(current) })); }
    catch { /* Continuation remains available while the page is open. */ }
    setReturning(true);
  }

  async function begin(external: boolean) {
    if (inFlight.current || !quote) return;
    inFlight.current = true;
    setPending(true);
    try {
      const current = await freshTransferQuote();
      if (!current || current.owner !== owner) {
        forget();
        setMessage("El pago ya no está disponible. Actualizá Mi Membresía.");
      } else if (transferFingerprint(current) !== transferFingerprint(quote)) {
        setQuote(current);
        clearContinuation();
        setMessage("Cambió el importe o el destino. Verificá los datos antes de transferir.");
      } else {
        remember(current);
        if (external) {
          dialog.current?.close();
          location.assign(mercadoPago);
        }
        else setBank(true);
      }
    } catch { setMessage("No pudimos revalidar el pago. Volvé a intentar con conexión."); }
    finally { inFlight.current = false; setPending(false); }
  }

  return <>
    <button ref={payButton} className={returning ? "transfer-secondary" : "transfer-primary"} type="button"
      aria-haspopup="dialog" disabled={pending} onClick={() => void open()}>
      {pending ? "Consultando cuota…" : returning ? "Volver a los datos de transferencia" : "Pagar"}
    </button>
    {returning && <div className="transfer-return">
      <p><strong>¿Ya realizaste la transferencia?</strong> Presentá el comprobante para que el gimnasio pueda revisar el pago.</p>
      <button className="transfer-primary" type="button" onClick={async () => {
        const started = startedQuote.current;
        if (!started) return;
        try {
          const current = await freshTransferQuote();
          if (startedQuote.current !== started) return;
          if (current && transferFingerprint(current) === transferFingerprint(started)) {
            onReceipt(started);
            return;
          }
          forget();
          setMessage("Cambió la cuota o el destino. Verificá los datos antes de cargar el comprobante.");
        } catch { setMessage("No pudimos revalidar la cuota. Volvé a intentar con conexión."); }
      }}>Presentar comprobante</button>
      <button type="button" onClick={forget}>Cancelar recorrido</button>
    </div>}
    <p className="transfer-feedback" role="status">{message}</p>
    <dialog ref={dialog} className="transfer-dialog" aria-labelledby="transfer-title" onClose={() => {
      if (!dialog.current?.open) payButton.current?.focus();
    }}>
      <header className="transfer-dialog-header">
        <h2 id="transfer-title">Pagar mi cuota</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Cerrar</button>
      </header>
      {quote && <>
        <TransferFields key={`${quote.destination.version}:${quote.cents}`} destination={quote.destination}
          amount={`${BigInt(quote.cents) / 100n},${String(BigInt(quote.cents) % 100n).padStart(2, "0")}`}/>
        <p id="transfer-external-help">Verificá el titular antes de confirmar. La transferencia se completa en Mercado Pago o en tu banco, fuera de CUEVA.</p>
        <div className="transfer-actions">
          <button className="transfer-primary" aria-describedby="transfer-external-help" type="button" disabled={pending} onClick={() => void begin(true)}>Abrir Mercado Pago</button>
          <button type="button" disabled={pending} onClick={() => void begin(false)}>Transferir desde otro banco</button>
        </div>
        <p className="transfer-feedback" role="status">{message}</p>
        {bank && <p className="student-note" role="status">Volvé a CUEVA después de transferir. Guardá tu comprobante en Archivos o Galería para adjuntarlo.</p>}
      </>}
    </dialog>
  </>;
}
