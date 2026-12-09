import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Transitions a room from `waiting` (lobby) to `in_progress`.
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
      console.error("[rooms/start] room lookup failed:", roomErr);
      return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
    }
    if (!room) {
      return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });
    }
    if (room.host_id !== user.id) {
      return NextResponse.json({ error: "只有房主可以開始遊戲。" }, { status: 403 });
    }
    if (room.status !== "waiting") {
      return NextResponse.json(
        { error: room.status === "in_progress" ? "遊戲已經開始了。" : "房間目前不在等待狀態，無法開始遊戲。" },
        { status: 409 }
      );
    }

    const admin = createAdminClient();
    const { data: updated, error: updateErr } = await admin
      .from("rooms")
      .update({ status: "in_progress" })
      .eq("id", params.id)
      .eq("status", "waiting")
      .select("id, status")
      .maybeSingle();

    if (updateErr) {
      console.error("[rooms/start] failed to update room status:", updateErr);
      return NextResponse.json({ error: "開始遊戲失敗，請稍後再試。" }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: "房間狀態已變更，無法開始遊戲。" }, { status: 409 });
    }

    return NextResponse.json({ ok: true, status: updated.status });
  } catch (err) {
    console.error("[rooms/start] unexpected error:", err);
    return NextResponse.json({ error: "開始遊戲時發生伺服器錯誤。" }, { status: 500 });
  }
}
