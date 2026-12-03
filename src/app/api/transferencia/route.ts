import { NextResponse } from "next/server";
import { productConfig, userClient } from "@/lib/product-auth/server";
import { studentAdmin } from "@/lib/students/server";
import { readRoutineJson } from "@/lib/routines/request";
import { readRenewal } from "@/lib/payments/membership";
import { transferAmount, type TransferDestination, type TransferQuote } from "@/lib/payments/transfer";

const reply = (data: object, status: number) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  if (!productConfig()) return reply({}, 404);
  const client = await userClient();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) return reply({}, 401);
  const [{ snapshot }, destination] = await Promise.all([
    readRenewal(client, null),
    client.rpc("cueva_transfer_destination", { p_admin: false }),
  ]);
  const cents = transferAmount(snapshot);
  if (!cents || !snapshot?.due_on || !destination.data || destination.error) return reply({}, 409);
  const quote: TransferQuote = {
    owner: user.id, cents, due: snapshot.due_on, period: snapshot.period_id ?? null,
    previous: snapshot.expected_previous ?? null, destination: destination.data as TransferDestination,
  };
  return reply(quote, 200);
}

export async function POST(request: Request) {
  const cfg = productConfig();
  if (!cfg || request.headers.get("origin") !== cfg.origin) return reply({ message: "Solicitud no permitida." }, 403);
  const client = await studentAdmin();
  if (!client) return reply({ message: "Acceso restringido." }, 403);
  const input = await readRoutineJson(request, 2048);
  if (!input || !Number.isSafeInteger(input.version) || input.version < 0 || input.version >= 2147483647
    || typeof input.holder !== "string" || typeof input.alias !== "string"
    || (input.account != null && typeof input.account !== "string")
    || typeof input.institution !== "string" || typeof input.enabled !== "boolean") {
    return reply({ message: "Revisá los datos de transferencia." }, 400);
  }
  const account = input.account?.trim() || null;
  if (account !== null && !/^[0-9]{22}$/.test(account)) {
    return reply({ message: "El CBU o CVU debe tener 22 dígitos." }, 400);
  }
  const { data, error } = await client.rpc("cueva_save_transfer_destination", {
    p_expected: input.version, p_holder: input.holder, p_alias: input.alias,
    p_account: account, p_institution: input.institution, p_enabled: input.enabled,
  });
  if (error?.code === "PT409") return reply({ message: "Los datos cambiaron. Recargá antes de volver a guardar." }, 409);
  if (error?.code === "23514") return reply({ message: "Revisá el titular, alias y CBU o CVU." }, 400);
  if (error) return reply({ message: "No pudimos guardar. Recargá para comprobar qué datos quedaron registrados." }, 503);
  return reply({ destination: data }, 200);
}
