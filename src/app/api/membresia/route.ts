import { NextResponse } from "next/server";
import { renewalInterfaceEnabled } from "@/lib/payments/membership";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { readRoutineJson } from "@/lib/routines/request";
import { uuid } from "@/lib/routines/types";

export async function POST(request: Request) {
  const reply = (data: object, status: number) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
  const cfg = productConfig();
  if (!cfg || !renewalInterfaceEnabled()) return reply({ message: "Renovación no disponible." }, 404);
  if (request.headers.get("origin") !== cfg.origin) return reply({ message: "Solicitud no permitida." }, 403);
  const auth = await userClient();
  const { data: { user }, error: authError } = await auth.auth.getUser();
  if (authError || !user) return reply({ message: "Ingresá para continuar." }, 401);
  const payload = await readRoutineJson(request, 1024);
  if (payload?.expectedOwner !== user.id) return reply({ message: "La cuenta cambió. Volvé a abrir Mi Membresía." }, 403);
  if (!payload || !(payload.previous === null || (typeof payload.previous === "string" && uuid.test(payload.previous)))) {
    return reply({ message: "Cuota inválida. Actualizá Mi Membresía." }, 400);
  }
  const { data, error } = await auth.rpc("cueva_membership_open", { p_student: null, p_previous: payload.previous });
  if (error) {
    if (error.code === "42501") return reply({ message: "Cuota no disponible para esta cuenta." }, 403);
    if (error.code === "P0001") return reply({ message: "Revisá el estado de tu membresía antes de presentar el comprobante." }, 409);
    return reply({ message: "No pudimos preparar la cuota. Podés reintentar." }, 503);
  }
  return reply({ period: data }, 200);
}
