"use client";
import { useEffect, useRef,useState } from "react";
import {useRouter} from "next/navigation";
import {toCents} from "@/lib/payments/money";
import { civilDateInput, parseCivilDate } from "@/lib/payments/civil-date";
import {clearPendingOperation,operationForSubmission,persistPendingOperation,readPendingOperation} from "@/lib/payments/operation-key";
export function BillingForm({kind,studentId,periodId,paymentId,month,today,actorId,previous,expectedDue,expectedRevision,fingerprint}:{kind:"price"|"period"|"payment"|"reverse"|"renewal_cash"|"renewal_due"|"renewal_first_due"|"renewal_adopt"|"renewal_reconcile";studentId?:string;periodId?:string;paymentId?:string;month:string;today:string;actorId:string;previous?:string|null;expectedDue?:string;expectedRevision?:number;fingerprint?:string}){
 const router=useRouter();const busy=useRef(false);const operation=useRef<{op:string;payload:string}|null>(null);const [pending,setPending]=useState(false),[message,setMessage]=useState("");const [operationPending,setOperationPending]=useState(false),[operationRejected,setOperationRejected]=useState(false);
 const storageKey=`cueva:billing-operation:${actorId}:${kind}:${studentId??"global"}:${periodId??paymentId??previous??"none"}`;
 useEffect(()=>{const saved=readPendingOperation(storageKey);if(!saved||busy.current)return;operation.current=saved;setOperationPending(true);setPending(true);busy.current=true;
  void (async()=>{try{const payload=JSON.parse(saved.payload) as Record<string,unknown>;const response=await fetch("/api/pagos",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:saved.op,p:payload})});const result=await response.json();setMessage(result.message??"No se pudo confirmar la operación pendiente.");if(response.ok){clearPendingOperation(storageKey);operation.current=null;setOperationPending(false);setOperationRejected(false);router.refresh();}else if(result.operation_not_applied===true){clearPendingOperation(storageKey);operation.current=null;setOperationRejected(true);}}catch{setMessage("No pudimos confirmar el resultado anterior. Conservamos la operación para reintentar sin duplicarla.");}finally{busy.current=false;setPending(false);}})();
 },[router,storageKey]);
 return <form className="student-form" {...(kind==="renewal_first_due"?{method:"post",action:"/api/pagos"}:{})} onSubmit={async e=>{e.preventDefault();if(busy.current)return;busy.current=true;setPending(true);setMessage("");try{const data=Object.fromEntries(new FormData(e.currentTarget));const p={kind,...(studentId?{student_id:studentId}:{}),...(periodId?{period_id:periodId}:{}),...(paymentId?{payment_id:paymentId}:{}),...data,...(kind==="renewal_cash"?{previous:previous??null}:{}),...(kind==="renewal_due"?{expected_due:expectedDue}:{}),...(kind==="renewal_first_due"?{expected_revision:expectedRevision}:{})};if("amount" in p){Object.assign(p,{cents:toCents(String(p.amount))});delete p.amount;}
 if (kind === "payment" || kind === "renewal_cash") {
  const bounds = kind === "renewal_cash" ? { max: today } : {};
  Object.assign(p, { paid_on: parseCivilDate(String(data.paid_on ?? ""), bounds) });
 }
 if (kind === "renewal_due" || kind === "renewal_first_due") {
  const bounds = kind === "renewal_first_due" ? { min: "1900-01-01", max: "2100-12-31" } : {};
  Object.assign(p, { due: parseCivilDate(String(data.due ?? ""), bounds) });
 }
 const payload=JSON.stringify(p);operation.current=operationForSubmission(operation.current??readPendingOperation(storageKey),payload,operationRejected,()=>crypto.randomUUID());persistPendingOperation(storageKey,operation.current);setOperationPending(true);setOperationRejected(false);const response=await fetch("/api/pagos",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:operation.current.op,p})});const result=await response.json();setMessage(result.message);if(response.ok){clearPendingOperation(storageKey);operation.current=null;setOperationPending(false);setOperationRejected(false);router.refresh();}else if(result.operation_not_applied===true){clearPendingOperation(storageKey);operation.current=null;setOperationRejected(true);} }catch(error){setOperationRejected(false);setMessage(error instanceof Error?error.message:"No se pudo guardar. Conservamos la operación pendiente.");}finally{busy.current=false;setPending(false);}}}>
 {kind==="price"&&<><h3>Precio mensual general</h3><label>Aplicar a períodos no creados desde<input type="month" name="month" required defaultValue={month} min={month}/></label><p>Los períodos existentes conservan sus importes. Un solo precio por mes de vigencia; no se cambia el historial.</p></>}
 {kind==="period"&&<><h3>Crear período mensual</h3><label>Mes del período<input type="month" name="month" required defaultValue={month}/></label><p>El vencimiento se calcula automáticamente en la base de datos según el día individual vigente del alumno. Si ese día no existe en el mes, se utiliza el último día y se recupera la referencia original en los meses siguientes.</p></>}
 {(kind==="price"||kind==="payment"||kind==="renewal_cash")&&<label>Importe en pesos<input name="amount" inputMode="numeric" required pattern="[0-9]{1,10}" placeholder="40000"/></label>}
 {kind==="payment"&&<><label>Fecha del pago (DD/MM/AA)<input name="paid_on" {...civilDateInput(today)}/></label><label>Medio<select name="method"><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option><option value="otro">Otro</option></select></label><p>La confirmación queda registrada con tu cuenta. No se aceptan anticipos ni excedentes.</p></>}
 {kind==="reverse"&&<label>Motivo de anulación<input name="reason" minLength={3} maxLength={300} required/></label>}
 {kind==="renewal_cash"&&<label>Fecha efectiva del pago (DD/MM/AA)<input name="paid_on" {...civilDateInput(today)}/></label>}
 {kind==="renewal_due"&&<><label>Nuevo vencimiento (DD/MM/AA)<input name="due" {...civilDateInput(expectedDue)}/></label><label>Motivo de corrección<input name="reason" minLength={3} maxLength={300} required/></label></>}
 {kind==="renewal_first_due"&&<><label>Fecha límite de la primera cuota (DD/MM/AA)<input name="due" {...civilDateInput(expectedDue)}/></label><label>Motivo<input name="reason" minLength={3} maxLength={300} required/></label></>}
 {(kind==="renewal_adopt"||kind==="renewal_reconcile")&&<input type="hidden" name="fingerprint" value={fingerprint}/>}
 {kind==="renewal_reconcile"&&<label>Motivo de conciliación<input name="reason" minLength={3} maxLength={300} required/></label>}
 {message&&<p role="status">{message}</p>}<button disabled={pending}>{pending?"Guardando…":({price:"Guardar precio",period:"Crear período",payment:"Confirmar pago",reverse:"Anular pago",renewal_cash:"Confirmar efectivo",renewal_due:"Confirmar vencimiento",renewal_first_due:"Guardar fecha límite",renewal_adopt:"Confirmar incorporación",renewal_reconcile:"Confirmar conciliación"}[kind])}</button>
 {operationPending&&operationRejected&&<p role="status">El servidor confirmó que el intento no se aplicó. Podés corregir los datos y volver a guardar.</p>}
 </form>;
}
