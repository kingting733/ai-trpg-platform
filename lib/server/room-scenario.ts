import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Scenario for a room whose scenario the caller cannot read under RLS.
 *
 * A creator may open a room on their own unpublished scenario to playtest it,
 * and friends may join by code — but RLS shows a draft only to its creator, so
 * for everyone else the `scenarios(...)` join comes back null and the game
 * would silently run with no story, map or endings. This reads it with the
 * service role instead, ONLY when the room's host is the scenario's creator:
 * anyone can insert a room pointing at any scenario id, and that must not
 * become a way to read or play somebody else's draft.
 *
 * Callers must have verified that the user belongs to the room.
 */
export async function loadDraftScenarioForRoom(
  room: { id?: string; scenario_id?: string | null; host_id?: string | null },
  columns: string,
): Promise<any | null> {
  if (!room.scenario_id || !room.host_id) return null;
  const { data, error } = await createAdminClient()
    .from("scenarios")
    .select(columns)
    .eq("id", room.scenario_id)
    .eq("creator_id", room.host_id)
    .maybeSingle();
  if (error) console.error(`[room-scenario] draft lookup failed for room ${room.id}:`, error);
  else if (!data) console.warn(`[room-scenario] room ${room.id}: scenario ${room.scenario_id} is not readable and not owned by the host`);
  return data ?? null;
}
