import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Computes DEX-descending turn order server-side, initializes `room_players.turn_order`,
 * sets `rooms.current_turn_player_id` + `current_round: 1`, and logs the turn order.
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
      .select("id, status, current_turn_player_id")
      .eq("id", params.id)
      .maybeSingle();

    if (roomErr) {
      console.error("[rooms/init-turns] room lookup failed:", roomErr);
      return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
    }
    if (!room) {
      return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });
    }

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
      .select("user_id, name, dex")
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

    const admin = createAdminClient();
    // Atomic claim: only the first concurrent request flips current_turn_player_id from NULL.
    const { data: claimedRoom, error: claimErr } = await admin
      .from("rooms")
      .update({ current_turn_player_id: firstPlayer.user_id, current_round: 1 })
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
      content: `Turn order: ${sorted.map((c) => `${c.name} (DEX ${c.dex})`).join(" → ")}`,
    });
    if (logErr) {
      console.error("[rooms/init-turns] failed to insert turn order log:", logErr);
      return NextResponse.json({ error: "寫入行動順序紀錄失敗。" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, alreadyInitialized: false });
  } catch (err) {
    console.error("[rooms/init-turns] unexpected error:", err);
    return NextResponse.json({ error: "初始化行動順序時發生伺服器錯誤。" }, { status: 500 });
  }
}
