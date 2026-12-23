import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadDraftScenarioForRoom } from "@/lib/server/room-scenario";

/** Map for a player in a draft playtest room, who cannot read the scenario row
 *  directly. Published scenarios never need this: the client reads those itself. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "請先登入。" }, { status: 401 });

  const { data: member, error: memberErr } = await supabase
    .from("room_players")
    .select("user_id")
    .eq("room_id", params.id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (memberErr) {
    console.error("[rooms/location-graph] room_players lookup failed:", memberErr);
    return NextResponse.json({ error: "驗證房間成員身分失敗。" }, { status: 500 });
  }
  if (!member) return NextResponse.json({ error: "你不在此房間中。" }, { status: 403 });

  const { data: room, error: roomErr } = await supabase
    .from("rooms")
    .select("id, scenario_id, host_id")
    .eq("id", params.id)
    .maybeSingle();
  if (roomErr) {
    console.error("[rooms/location-graph] room lookup failed:", roomErr);
    return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
  }
  if (!room) return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });

  const scenario = await loadDraftScenarioForRoom(room, "location_graph");
  return NextResponse.json({ location_graph: scenario?.location_graph ?? null });
}
