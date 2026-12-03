import { NextResponse } from "next/server";
import { studentAdmin } from "@/lib/students/server";
import { productConfig } from "@/lib/product-auth/server";
import { isDefinitiveDatabaseError } from "@/lib/payments/operation-key";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date=/^\d{4}-\d{2}-\d{2}$/;
const matches=(value:unknown,pattern:RegExp)=>typeof value==="string"&&pattern.test(value);
export async function POST(req:Request){
 const reply=(message:string,status:number,operationNotApplied=true)=>NextResponse.json({message,operation_not_applied:operationNotApplied},{status,headers:{"Cache-Control":"no-store"}});
 const cfg=productConfig();if(!cfg)return reply("Acceso no disponible.",404);
 if(req.headers.get("origin")!==cfg.origin)return reply("Solicitud no permitida.",403);
 const client=await studentAdmin();if(!client)return reply("Acceso restringido.",403);
 if(!req.headers.get("content-type")?.startsWith("application/json"))return reply("Formato inválido.",415);
 const reader=req.body?.getReader();if(!reader)return reply("Datos inválidos.",400);
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();return reply("Solicitud demasiado extensa.",413);}chunks.push(value);}
 let data;try{data=JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));}catch{return reply("Datos inválidos.",400);}
 if(!data||!matches(data.op,uuid)||!data.p||typeof data.p!=="object")return reply("Datos inválidos.",400);
 const p=data.p;
 const membershipKind=p.kind==="renewal_cash"||p.kind==="renewal_due"||p.kind==="renewal_adopt"||p.kind==="renewal_reconcile"||p.kind==="renewal_first_due";
 if(membershipKind&&process.env.CUEVA_MEMBERSHIP_RENEWAL_ENABLED!=="1")return reply("Renovación no disponible.",404);
 if(membershipKind&&!matches(p.student_id,uuid))return reply("Ficha inválida.",400);
 if(p.kind==="renewal_cash"&&(!(p.previous===null||matches(p.previous,uuid))
   ||!matches(p.cents,/^[1-9]\d{0,11}$/)||!matches(p.paid_on,date)))return reply("Pago inválido.",400);
 if(p.kind==="renewal_due"&&(!matches(p.period_id,uuid)||!matches(p.expected_due,date)||!matches(p.due,date)
   ||typeof p.reason!=="string"||p.reason.trim().length<3||p.reason.length>300))return reply("Corrección inválida.",400);
 if(p.kind==="renewal_first_due"&&(!Number.isSafeInteger(p.expected_revision)||p.expected_revision<0||p.expected_revision>=2147483647
   ||!matches(p.due,date)||typeof p.reason!=="string"||p.reason.trim().length<3||p.reason.length>300))
   return reply("Revisá la fecha y el motivo.",400);
 if(p.kind==="renewal_reconcile"&&(!matches(p.period_id,uuid)||!matches(p.fingerprint,/^[a-f0-9]{32}$/)||typeof p.reason!=="string"||p.reason.trim().length<3||p.reason.length>300))
   return reply("Conciliación inválida.",400);
 if(p.kind==="renewal_adopt"&&(!matches(p.period_id,uuid)||!matches(p.fingerprint,/^[a-f0-9]{32}$/)))
   return reply("Evidencia de transición inválida.",400);
 let rpc: [string,Record<string,unknown>];
 switch(p.kind){
   case "renewal_cash":
     rpc=["cueva_membership_cash_payment",{p_operation:data.op,p_student:p.student_id,p_previous:p.previous,p_cents:p.cents,p_paid_on:p.paid_on}];
     break;
   case "renewal_due":
     rpc=["cueva_membership_adjust_due",{p_operation:data.op,p_student:p.student_id,p_period:p.period_id,p_expected:p.expected_due,p_due:p.due,p_reason:p.reason}];
     break;
   case "renewal_first_due":
     rpc=["cueva_membership_set_first_due",{p_operation:data.op,p_student:p.student_id,p_expected:p.expected_revision,p_due:p.due,p_reason:p.reason}];
     break;
   case "renewal_reconcile":
     rpc=["cueva_membership_reconcile",{p_operation:data.op,p_student:p.student_id,p_period:p.period_id,p_fingerprint:p.fingerprint,p_reason:p.reason}];
     break;
   case "renewal_adopt":
     rpc=["cueva_membership_adopt_legacy",{p_operation:data.op,p_student:p.student_id,p_period:p.period_id,p_fingerprint:p.fingerprint}];
     break;
   default:
     rpc=["cueva_billing_write",{op:data.op,p}];
 }
 const {data:operationId,error}=await client.rpc(...rpc);
 if(error?.code==="PGRST202"&&p.kind==="renewal_first_due")return reply("El vencimiento de primera cuota todavía no está disponible.",503);
 if(p.kind==="renewal_first_due"&&["22007","22008","22023"].includes(error?.code??""))return reply("Revisá la fecha y el motivo.",400);
 if(!error&&operationId===null)return reply("La operación fue rechazada y no se aplicó. Revisá el historial antes de corregir los datos.",409);
 if(error){const known=error.code==="P0001";const duplicate=error.code==="23505";return reply(known?error.message:duplicate?"Ya existe ese período, precio o anulación. Revisá el historial.":"No se pudo guardar. Si el resultado no aparece, reintentá sin modificar los datos.",known||duplicate?409:503,isDefinitiveDatabaseError(error.code));}
 return reply("Operación registrada.",200);
}
