import { createClient } from "@/lib/supabase/server";
import { HomePage, type HomeScenario } from "@/components/HomePage";

export const dynamic = "force-dynamic";

const BASE = "id, title, genre, description, max_players, difficulty, estimated_play_time, cover_image_url";

// YYYY-MM-DD for "now" in Hong Kong time (UTC+8) — matches the daily publish day.
function hktToday(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function loadScenarios(): Promise<HomeScenario[] | null> {
  const supabase = createClient();
  const query = (columns: string) =>
    supabase.from("scenarios").select(columns).eq("status", "published").order("created_at", { ascending: false });
  // Try to include the daily columns, but never let their absence (e.g. the
  // daily migration hasn't been run yet) wipe out the whole library.
  let { data, error } = await query(`${BASE}, is_daily, daily_date`);
  if (error) ({ data, error } = await query(BASE));
  if (error) {
    console.error("[home] scenario list failed:", error);
    return null;
  }
  const today = hktToday();
  const rows = (data ?? []) as unknown as (HomeScenario & { is_daily?: boolean; daily_date?: string | null })[];
  return rows
    .map(({ is_daily, daily_date, ...s }) => ({ ...s, today: !!is_daily && daily_date === today }))
    .sort((a, b) => Number(b.today) - Number(a.today));
}

export default async function ScenariosPage() {
  return <HomePage scenarios={await loadScenarios()} />;
}
