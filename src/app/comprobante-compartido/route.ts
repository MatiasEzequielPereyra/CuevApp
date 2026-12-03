export function POST() {
  return new Response(null, { status: 303, headers: {
    Location: "/mi-membresia?comprobante=no-disponible",
    "Cache-Control": "private, no-store",
  } });
}
