import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadDraftScenarioForRoom } from "@/lib/server/room-scenario";
import {
  coerceLocationGraph,
  initLocationState,
  applyDiscovers,
  evaluateUnlocks,
  locationShortName,
} from "@/lib/game/locations";

/**
 * Computes DEX-descending turn order server-side, seeds deterministic
 * `location_state` from the scenario graph (so Turn 1 always has a valid map
 * even if `/api/gm/opening` later fails or is retried), initializes
 * `room_players.turn_order`, sets `rooms.current_turn_player_id` +
 * `current_round: 1`, and logs turn order / start-node media / initial unlocks.
 * Idempotent under concurrent calls via an atomic NULL-check on `current_turn_player_id`.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "請先登入。" }, { status: 401 });

    // Caller must be a player in this room.
    const { data: rp, error: rpErr } = await supabase
      .from("room_players")
      .select("user_id")
      .eq("room_id", params.id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (rpErr) {
      console.error("[rooms/init-turns] room_players lookup failed:", rpErr);
      return NextResponse.json({ error: "驗證房間成員身分失敗。" }, { status: 500 });
    }
    if (!rp) {
      return NextResponse.json({ error: "你不在此房間中。" }, { status: 403 });
    }

    const { data: room, error: roomErr } = await supabase
      .from("rooms")
      .select("id, status, scenario_id, host_id, current_turn_player_id, location_state, scenarios(location_graph)")
      .eq("id", params.id)
      .maybeSingle();

    if (roomErr) {
      console.error("[rooms/init-turns] room lookup failed:", roomErr);
      return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
    }
    if (!room) {
      return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });
    }

    // A draft room's scenario is hidden from everyone but its creator by RLS.
    if (!(room as any).scenarios) (room as any).scenarios = await loadDraftScenarioForRoom(room, "location_graph");

    // Idempotent: if already initialized, succeed without re-writing or double-logging.
    if (room.current_turn_player_id) {
      return NextResponse.json({ ok: true, alreadyInitialized: true });
    }
    if (room.status !== "in_progress") {
      return NextResponse.json({ error: "房間尚未開始或已結束，無法初始化行動順序。" }, { status: 409 });
    }

    // Server computes turn order directly from persisted characters (ignore request body).
    const { data: characters, error: charsErr } = await supabase
      .from("characters")
      .select("id, user_id, name, dex")
      .eq("room_id", params.id);

    if (charsErr) {
      console.error("[rooms/init-turns] characters lookup failed:", charsErr);
      return NextResponse.json({ error: "讀取調查員資料失敗。" }, { status: 500 });
    }
    if (!characters || characters.length === 0) {
      return NextResponse.json({ error: "房間內尚無調查員，無法初始化行動順序。" }, { status: 400 });
    }

    const sorted = [...characters].sort((a, b) => b.dex - a.dex);
    const firstPlayer = sorted[0];

    // Seed deterministic location_state here so Turn 1 has a valid map immediately,
    // independent of the LLM call in /api/gm/opening. Never overwrite an existing one.
    const locationGraph = coerceLocationGraph((room as any).scenarios?.location_graph);
    let locationState: ReturnType<typeof initLocationState> | null = null;
    let startNode: NonNullable<typeof locationGraph>["nodes"][number] | undefined;
    let unlockedNames: string[] = [];
    if (locationGraph && room.location_state == null) {
      locationState = initLocationState(locationGraph);
      if (locationState.current) {
        for (const c of sorted) locationState.positions[c.id] = locationState.current;
        startNode = locationGraph.nodes.find((n) => n.id === locationState!.current);
        applyDiscovers(locationGraph, locationState, locationState.current);
        const unlocks = evaluateUnlocks(locationGraph, locationState, 1, {});
        unlockedNames = unlocks.unlocked.map((n) => locationShortName(n.name));
      }
    }

    const admin = createAdminClient();
    // Atomic claim: only the first concurrent request flips current_turn_player_id from NULL.
    const { data: claimedRoom, error: claimErr } = await admin
      .from("rooms")
      .update({
        current_turn_player_id: firstPlayer.user_id,
        current_round: 1,
        ...(locationState ? { location_state: locationState } : {}),
      })
      .eq("id", params.id)
      .is("current_turn_player_id", null)
      .select("id")
      .maybeSingle();

    if (claimErr) {
      console.error("[rooms/init-turns] failed to update room turn state:", claimErr);
      return NextResponse.json({ error: "初始化回合失敗，請稍後再試。" }, { status: 500 });
    }
    if (!claimedRoom) {
      return NextResponse.json({ ok: true, alreadyInitialized: true });
    }

    const orderResults = await Promise.all(
      sorted.map((char, i) =>
        admin
          .from("room_players")
          .update({ turn_order: i + 1 })
          .eq("room_id", params.id)
          .eq("user_id", char.user_id)
      )
    );
    const failedOrder = orderResults.find((r) => r.error);
    if (failedOrder?.error) {
      console.error("[rooms/init-turns] failed to update room_players turn_order:", failedOrder.error);
      return NextResponse.json({ error: "設定玩家行動順序失敗。" }, { status: 500 });
    }

    const { error: logErr } = await admin.from("story_logs").insert({
      room_id: params.id,
      round_number: 1,
      entry_type: "system",
      content: `行動順序：${sorted.map((c) => `${c.name}（敏捷 ${c.dex}）`).join(" → ")}`,
    });
    if (logErr) {
      console.error("[rooms/init-turns] failed to insert turn order log:", logErr);
      return NextResponse.json({ error: "寫入行動順序紀錄失敗。" }, { status: 500 });
    }

    // Starting scene media & initial unlocks fire exactly once under the atomic claim.
    if (locationState?.current && startNode) {
      const startImage = startNode.node_image?.trim();
      const startText = startNode.node_text?.trim();
      if (startImage || startText) {
        const { error: mediaLogErr } = await admin.from("story_logs").insert({
          room_id: params.id,
          round_number: 1,
          entry_type: "location_media",
          content:
            startText && startText.length > 0
              ? startText
              : `📍 你身處「${locationShortName(startNode.name)}」。`,
          media_url: startImage || null,
        });
        if (mediaLogErr) {
          console.error("[rooms/init-turns] failed to insert location_media story_log:", mediaLogErr);
        }
      }
      if (unlockedNames.length > 0) {
        const { error: unlockLogErr } = await admin.from("story_logs").insert({
          room_id: params.id,
          round_number: 1,
          entry_type: "system",
          content: `🗺 新地點解鎖：${unlockedNames.join("、")}`,
        });
        if (unlockLogErr) {
          console.error("[rooms/init-turns] failed to insert unlock story_log:", unlockLogErr);
        }
      }
    }

    return NextResponse.json({ ok: true, alreadyInitialized: false });
  } catch (err) {
    console.error("[rooms/init-turns] unexpected error:", err);
    return NextResponse.json({ error: "初始化行動順序時發生伺服器錯誤。" }, { status: 500 });
  }
}
