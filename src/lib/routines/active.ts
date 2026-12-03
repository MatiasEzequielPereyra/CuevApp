import type { studentAdmin } from "@/lib/students/server";

type Client = NonNullable<Awaited<ReturnType<typeof studentAdmin>>>;
export type RoutineActiveState = {
  student_id: string;
  draft_revision: number;
  retired_revision: number;
  publication_id: string | null;
};

export async function readRoutineStates(client: Client, ids: string[]) {
  if (!ids.length) return { data: [] as RoutineActiveState[], error: null, supported: true };
  const result = await client.rpc("cueva_routine_active_states", { p_students: ids });
  return { data: (result.data ?? []) as RoutineActiveState[], error: result.error, supported: result.error?.code !== "PGRST202" };
}
