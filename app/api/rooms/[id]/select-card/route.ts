import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanLook } from "@/lib/game/look";

/**
 * SECURITY PHASE 2 (docs/design/security-hardening-pass.md): character
 * creation moved server-side. The old client-side `characters` INSERT copied
 * card stats in the browser — a modified client could forge hp/skills/
 * cthulhu_knowledge/mythos_skills into a room. Here EVERY field derives from
 * the card row the server reads itself; the client only names WHICH card.
 * After the phase-2 migration drops the client INSERT policy, this route is
 * the only way into `characters`.
 */
function canAttachCharacterToRoom(room: {
  status: string | null;
  current_round: number | null;
  current_turn_player_id: string | null;
}): boolean {
  return (
    (room.status === "waiting" || room.status === "in_progress") &&
    (room.current_round ?? 0) === 0 &&
    room.current_turn_player_id === null
  );
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { cardId } = (await req.json()) as { cardId?: string };
  if (!cardId) return NextResponse.json({ error: "缺少調查員卡。" }, { status: 400 });

  // Room must still be pre-round-1 (waiting or just-started before turns init).
  const { data: room, error: roomErr } = await supabase
    .from("rooms")
    .select("id, status, current_round, current_turn_player_id")
    .eq("id", params.id)
    .maybeSingle();
  if (roomErr) {
    console.error("[select-card] room lookup failed:", roomErr);
    return NextResponse.json({ error: "讀取房間資料失敗。" }, { status: 500 });
  }
  if (!room) return NextResponse.json({ error: "找不到此房間。" }, { status: 404 });
  if (!canAttachCharacterToRoom(room)) {
    return NextResponse.json({ error: "冒險已經開始或已結束，無法再選擇調查員。" }, { status: 409 });
  }

  // Must be a player in this room, without a character already.
  const { data: rp } = await supabase
    .from("room_players")
    .select("user_id, character_id")
    .eq("room_id", params.id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!rp) return NextResponse.json({ error: "你不在此房間中。" }, { status: 403 });
  if (rp.character_id) return NextResponse.json({ error: "你已選擇了調查員。" }, { status: 409 });

  // The card must be the user's own; every stat comes from THIS row.
  const { data: card } = await supabase
    .from("character_cards")
    .select("*")
    .eq("id", cardId)
    .eq("user_id", user.id)
    .single();
  if (!card) return NextResponse.json({ error: "找不到你的調查員卡。" }, { status: 404 });

  // A card on an active interlude mission can't enter a room. (The DB trigger
  // reject_busy_card enforces this too — this check just gives a clean error.)
  const { data: busy } = await supabase
    .from("card_missions")
    .select("id")
    .eq("card_id", card.id)
    .is("claimed_at", null)
    .maybeSingle();
  if (busy) return NextResponse.json({ error: "此調查員正在執行幕間任務，無法進入故事。" }, { status: 409 });

  // A card already active in another live room cannot enter a second room.
  const admin = createAdminClient();
  const { data: activeChars, error: activeErr } = await admin
    .from("characters")
    .select("id, room_id, rooms!inner(status)")
    .eq("source_card_id", card.id)
    .neq("room_id", params.id)
    .in("rooms.status", ["waiting", "in_progress"]);
  if (activeErr) {
    console.error("[select-card] active room check failed:", activeErr);
    return NextResponse.json({ error: "驗證調查員狀態失敗，請稍後再試。" }, { status: 500 });
  }
  if (activeChars && activeChars.length > 0) {
    return NextResponse.json(
      { error: "此調查員正在另一場冒險中，無法同時進入多個房間。" },
      { status: 409 },
    );
  }

  // Left out when unset, so a room still opens on a database without the column.
  const look = cleanLook(card.look);
  const { data: newChar, error: insertErr } = await admin
    .from("characters")
    .insert({
      user_id: user.id, room_id: params.id, source_card_id: card.id,
      name: card.name, hp: card.hp, san: card.san, mp: card.mp,
      str: card.str, con: card.con, siz: card.siz, dex: card.dex,
      app: card.app, int: card.int, pow: card.pow, edu: card.edu,
      luck: card.luck, skills: card.skills ?? {}, occupation: card.occupation ?? null,
      cthulhu_knowledge: card.cthulhu_knowledge ?? 0, mythos_skills: card.mythos_skills ?? [],
      ...(look ? { look } : {}),
    })
    .select("id")
    .single();
  if (insertErr || !newChar) {
    const msg = insertErr?.message ?? "";
    const isBusyErr = msg.includes("幕間任務") || msg.includes("另一場冒險");
    if (!isBusyErr) console.error("[select-card] characters insert failed:", insertErr);
    return NextResponse.json(
      { error: insertErr?.message ?? "選擇調查員失敗。" },
      { status: isBusyErr ? 409 : 500 },
    );
  }

  const { error: rpErr } = await admin
    .from("room_players")
    .update({ character_id: newChar.id })
    .eq("room_id", params.id)
    .eq("user_id", user.id);
  if (rpErr) return NextResponse.json({ error: rpErr.message }, { status: 500 });

  return NextResponse.json({ characterId: newChar.id });
}
