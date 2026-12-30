import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanLook } from "@/lib/game/look";

/** Save a card's 造型. Cosmetic only: the body is rebuilt from the known parts
 *  (cleanLook), so nothing else a client sends can reach the row. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "請先登入。" }, { status: 401 });

  const body = await request.json().catch(() => null) as { look?: unknown } | null;
  const look = cleanLook(body?.look);
  if (!look) return NextResponse.json({ error: "這個造型不能用，請重新選。" }, { status: 400 });

  // Service-role writes (no client UPDATE policy); the user_id filter scopes
  // both to the caller's own rows.
  const admin = createAdminClient();
  const { data: card, error } = await admin
    .from("character_cards")
    .update({ look })
    .eq("id", params.id)
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();
  if (error) {
    // Most likely add_character_look.sql has not been run on this database.
    console.error("[characters/look] card update failed:", error.code, error.message);
    return NextResponse.json({ error: "造型存不起來，請稍後再試。" }, { status: 500 });
  }
  if (!card) return NextResponse.json({ error: "找不到這張卡。" }, { status: 404 });

  // The same investigator may already be sitting in a room.
  const { error: roomErr } = await admin
    .from("characters")
    .update({ look })
    .eq("source_card_id", params.id)
    .eq("user_id", user.id);
  if (roomErr) console.error("[characters/look] room copy failed:", roomErr.code, roomErr.message);

  return NextResponse.json({ look });
}
