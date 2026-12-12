// Supabase ranges are inclusive. Fetch one extra row to detect the next page.
export function inboxWindow(value: string | string[] | undefined) {
  const size = 50;
  const page = typeof value === "string" && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 1;
  const from = (page - 1) * size;
  return { page, from, to: from + size, size };
}
