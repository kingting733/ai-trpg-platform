import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Ends an active room by setting `status: "completed"`.
 * Host-only; uses the service-role client so client `rooms` UPDATE policies
 * can be removed during RLS hardening.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "請先登入。" }, { status: 401 });

    const { data: room, error: roomErr } = await supabase
      .from("rooms")
      .select("id, host_id, status")
      .eq("id", params.id)
      .maybeSingle();

    if (roomErr) {
      console.error("[rooms/end] room lookup failed:", roomErr);
      return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
    }
    if (!room) {
      return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });
    }
    if (room.host_id !== user.id) {
      return NextResponse.json({ error: "只有房主可以結束遊戲。" }, { status: 403 });
    }
    if (room.status === "completed") {
      return NextResponse.json({ ok: true, status: "completed" });
    }

    const admin = createAdminClient();
    const { error: updateErr } = await admin
      .from("rooms")
      .update({
        status: "completed",
        current_turn_player_id: null,
        current_choices: [],
        current_choices_for_player_id: null,
      })
      .eq("id", params.id);

    if (updateErr) {
      console.error("[rooms/end] failed to complete room:", updateErr);
      return NextResponse.json({ error: "結束遊戲失敗，請稍後再試。" }, { status: 500 });
    }

    return NextResponse.json({ ok: true, status: "completed" });
  } catch (err) {
    console.error("[rooms/end] unexpected error:", err);
    return NextResponse.json({ error: "結束遊戲時發生伺服器錯誤。" }, { status: 500 });
  }
}
