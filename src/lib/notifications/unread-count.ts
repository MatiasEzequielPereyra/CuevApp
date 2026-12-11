import type { SupabaseClient } from "@supabase/supabase-js";

export async function countUnreadNotices(client: SupabaseClient): Promise<number | null> {
  const { count, error } = await client.from("cueva_notification_inbox")
    .select("id", { count: "exact", head: true })
    .is("read_at", null);
  return error ? null : count;
}
