"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

function generateRoomCode() {
  return Math.random().toString(36).substring(2, 7).toUpperCase();
}

/**
 * One click opens a room and goes to its lobby. There used to be a form in
 * between asking for a room name and a player cap: the room is now named after
 * its scenario, and the cap is the one the scenario already declares.
 */
export function useCreateRoom() {
  const router = useRouter();
  const busy = useRef(false); // state alone lets a fast double click through
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(scenarioId: string): Promise<string | null> {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      router.push(`/login?next=${encodeURIComponent(`/scenarios/${scenarioId}`)}`);
      return null;
    }

    const { data: scenario, error: scenarioError } = await supabase
      .from("scenarios")
      .select("id, title, max_players, status, creator_id")
      .eq("id", scenarioId)
      .maybeSingle();
    if (scenarioError) {
      console.error("[create-room] scenario lookup failed:", scenarioError);
      return "建立房間失敗，請稍後再試。";
    }
    // Published scenarios are open to everyone; an unpublished one only to its
    // own creator, for playtesting. (Admins can READ every draft, so visibility
    // alone is not permission.)
    if (!scenario || (scenario.status !== "published" && scenario.creator_id !== user.id)) {
      return "找不到劇本或劇本尚未發佈，請選擇其他劇本。";
    }

    const row = {
      scenario_id: scenario.id,
      host_id: user.id,
      name: scenario.title,
      max_players: Math.min(6, Math.max(1, Number(scenario.max_players) || 4)),
      status: "waiting",
      current_round: 0,
    };
    const insert = () =>
      supabase.from("rooms").insert({ ...row, room_code: generateRoomCode() }).select("id").single();
    let { data: room, error: roomError } = await insert();
    if (roomError?.code === "23505") ({ data: room, error: roomError } = await insert()); // code already taken
    if (roomError || !room) {
      console.error("[create-room] room insert failed:", roomError);
      return "建立房間失敗，請稍後再試。";
    }

    const { error: joinError } = await supabase
      .from("room_players")
      .insert({ room_id: room.id, user_id: user.id });
    if (joinError) {
      console.error("[create-room] host could not join own room:", joinError);
      return "房間已建立，但未能加入，請再試一次。";
    }
    router.push(`/rooms/${room.id}/lobby`);
    return null;
  }

  async function createRoom(scenarioId: string) {
    if (busy.current) return;
    busy.current = true;
    setCreatingId(scenarioId);
    setError(null);
    let failure: string | null;
    try {
      failure = await run(scenarioId);
    } catch (err) {
      console.error("[create-room] request failed:", err);
      failure = "網路錯誤，請再試一次。";
    }
    // On success stay busy: the lobby is loading and a second click must not
    // open a second room.
    if (failure) {
      setError(failure);
      setCreatingId(null);
      busy.current = false;
    }
  }

  return { createRoom, creatingId, error };
}
