"use client";

import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { maxReceiptBytes, receiptType } from "@/lib/receipts/contracts";
import { pesos } from "@/lib/payments/money";
import { formatCivilDate } from "@/lib/payments/civil-date";
import { transferFingerprint, type TransferQuote } from "@/lib/payments/transfer";
import { freshTransferQuote, TransferPayment } from "@/components/payments/transfer-payment";

export function ReceiptUpload({ period, expectedPrevious = null, owner, cents, due, canTransfer }: {
  period: string | null; expectedPrevious?: string | null; owner: string; cents?: string | undefined; due?: string | undefined; canTransfer?: boolean;
}) {
  const router = useRouter();
  const openedPeriod = useRef(period);
  const operation = useRef<string | null>(null);
  const busy = useRef(false);
  const submitAttempted = useRef(false);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [binding, setBinding] = useState<TransferQuote | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const previewHeading = useId();
  const fileHelp = useId();

  useEffect(() => {
    if (preview) return () => URL.revokeObjectURL(preview);
  }, [preview]);
  useEffect(() => {
    if (uploadOpen) picker.current?.focus();
  }, [uploadOpen]);

  function selectFile(next: File | null) {
    setFile(null);
    setPreview(null);
    operation.current = null;
    submitAttempted.current = false;
    setMessage("");
    if (!next) return;
    const type = receiptType(next.name);
    if (!type || (next.type && next.type !== type) || !next.size || next.size > maxReceiptBytes) {
      setMessage("Elegí un JPG, PNG o PDF de hasta 10 MB.");
      return;
    }
    setFile(next);
    setPreview(URL.createObjectURL(next));
  }

  async function upload(file: File) {
    if (busy.current || done) return;
    const type = receiptType(file.name);
    if (!type || (file.type && file.type !== type)) {
      setMessage("Elegí un archivo JPG, PNG o PDF.");
      return;
    }
    if (!file.size || file.size > maxReceiptBytes) {
      setMessage("El archivo debe pesar hasta 10 MB y no estar vacío.");
      return;
    }

    busy.current = true;
    setPending(true);
    setMessage("Preparando comprobante.");
    operation.current ??= crypto.randomUUID();
    try {
      let bindingValid = true;
      if (binding) {
        const current = await freshTransferQuote();
        const openedSameOffer = current?.period && !binding.period
          && transferFingerprint(current) === transferFingerprint({ ...binding, period: current.period });
        if (openedSameOffer) openedPeriod.current = current.period;
        const same = current && (openedSameOffer || transferFingerprint(current) === transferFingerprint(binding));
        bindingValid = Boolean(same);
        if (!bindingValid && !submitAttempted.current) {
          throw new Error("Cambió la cuota o el destino. Recargá Mi Membresía y revisá los datos antes de enviar.");
        }
      }
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
      const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      if (!openedPeriod.current) {
        const response = await fetch("/api/membresia", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedOwner: owner, previous: binding ? binding.previous : expectedPrevious }),
        });
        const prepared = await response.json();
        if (!response.ok || typeof prepared.period !== "string") {
          throw new Error(prepared.message || "No pudimos preparar la cuota.");
        }
        openedPeriod.current = prepared.period;
        if (binding) {
          const current = await freshTransferQuote();
          if (!current || transferFingerprint(current) !== transferFingerprint({ ...binding, period: prepared.period })) {
            throw new Error("Cambió la cuota o el destino. Recargá Mi Membresía y revisá los datos antes de enviar.");
          }
        }
      }
      const payload = { expectedOwner: owner, id: operation.current, period: openedPeriod.current, extension: file.name.split(".").at(-1), type, size: file.size, hash };
      const request = async (action: "prepare" | "submit", uploadId?: string, id = payload.id) => {
        const response = await fetch("/api/comprobantes", {
          method: "POST", headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(60000), body: JSON.stringify({ ...payload, id, action, uploadId, recover: action === "prepare" }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No pudimos confirmar la carga.");
        return result;
      };
      const prepared = await request("prepare");
      if (!prepared.submitted) {
        if (!bindingValid) throw new Error("Cambió la cuota o el destino. Recargá Mi Membresía y revisá los datos antes de enviar.");
        if (typeof prepared.operationId !== "string" || typeof prepared.uploadId !== "string") {
          throw new Error("No pudimos identificar la carga.");
        }
        operation.current = prepared.operationId;
        if (!prepared.uploaded) {
          if (typeof prepared.uploadUrl !== "string") throw new Error("No pudimos preparar la carga.");
          setMessage("Subiendo comprobante.");
          const sent = await fetch(prepared.uploadUrl, {
            method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" },
            body: file, signal: AbortSignal.timeout(180000),
          });
          // A concurrent retry may have created the immutable object already.
          if (!sent.ok && sent.status !== 409 && sent.status !== 400) throw new Error("Falló la carga. Podés reintentar.");
        }
        setMessage("Verificando el archivo.");
        submitAttempted.current = true;
        const submitted = await request("submit", prepared.uploadId, prepared.operationId);
        if (!submitted.submitted) throw new Error("No pudimos confirmar la presentación.");
      }
      setDone(true);
      setFile(null);
      setPreview(null);
      try { localStorage.removeItem(`cueva:transfer:${owner}`); } catch { /* Storage is optional. */ }
      setMessage("Comprobante enviado. Pendiente de aprobación. Tu membresía se actualizará cuando el gimnasio confirme el pago.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se confirmó la carga. Podés reintentar.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const expectedCents = binding?.cents ?? cents;
  const receiptDue = binding?.due ?? due;
  const form = <form className="student-form receipt-form" onSubmit={event => {
    event.preventDefault();
    if (file) void upload(file);
  }}>
    <label>Archivo del comprobante
      <input ref={picker} name="receipt" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
        aria-describedby={fileHelp} disabled={pending || done} onChange={event => selectFile(event.target.files?.item(0) ?? null)}/>
    </label>
    <p id={fileHelp}>Elegí un JPG, PNG o PDF de hasta 10 MB desde Archivos o Galería.</p>
    {file && <section className="transfer-preview" aria-labelledby={previewHeading}>
      <h3 id={previewHeading}>Revisá el comprobante</h3>
      <p>{file.name}</p>
      <dl className="transfer-beneficiary">
        {receiptDue && <div><dt>Cuota con vencimiento</dt><dd><time dateTime={receiptDue}>{formatCivilDate(receiptDue)}</time></dd></div>}
        {expectedCents && <div><dt>Importe esperado</dt><dd>{pesos(expectedCents)}</dd></div>}
        {binding && <div><dt>Titular</dt><dd>{binding.destination.holder}</dd></div>}
      </dl>
      {preview && (receiptType(file.name) === "application/pdf"
        ? <><iframe title="Vista previa del comprobante PDF" src={preview} sandbox=""/>
          <a href={preview} download={file.name}>Abrir PDF con el visor del dispositivo</a></>
        : <Image src={preview} alt="Vista previa del comprobante" unoptimized width={380} height={240}/>)}
      <div className="transfer-actions">
        <button type="button" disabled={pending} onClick={() => picker.current?.click()}>Cambiar archivo</button>
        <button type="button" disabled={pending} onClick={() => {
          if (picker.current) picker.current.value = "";
          selectFile(null);
          picker.current?.focus();
        }}>Cancelar</button>
      </div>
    </section>}
    <button disabled={pending || done || !file}>{pending ? "Procesando comprobante" : canTransfer ? "Enviar comprobante" : "Presentar comprobante"}</button>
    {message && <p role="status">{message}</p>}
  </form>;
  if (!canTransfer) return form;
  return <>
    <TransferPayment owner={owner}
      onReceipt={quote => {
        if (busy.current || done) return;
        if (file && binding && transferFingerprint(quote) !== transferFingerprint(binding)) {
          if (picker.current) picker.current.value = "";
          selectFile(null);
        }
        openedPeriod.current = quote.period;
        setBinding(quote);
        if (uploadOpen) picker.current?.focus();
        setUploadOpen(true);
      }}
      onSharedFile={(shared, quote) => {
        if (busy.current || done) return;
        openedPeriod.current = quote.period;
        setBinding(quote);
        selectFile(shared);
        if (uploadOpen) picker.current?.focus();
        setUploadOpen(true);
      }}/>
    <div hidden={!uploadOpen} className="transfer-receipt">{form}</div>
  </>;
}

