"use client";

import { useMemo } from "react";
import { buildStoryRelations, type StoryDraft } from "@/lib/game/story-relations";
import { liveWorld, readWorld, type Player } from "@/lib/game/story-run";
import { WorldBoard } from "./WorldBoard";

type Saved = { state: unknown; npcStates: unknown; progress: unknown; round: number; players: Player[] };

/** Read-only view of one running room, judged by the same rules as the game. */
export function LiveRoomBoard({ draft, saved }: { draft: StoryDraft; saved: Saved }) {
  const view = useMemo(() => {
    const index = buildStoryRelations(draft);
    return index.graph && readWorld(index, liveWorld(index, saved));
  }, [draft, saved]);
  if (!view) return <p className="text-sm text-slate-300">這個劇本沒有設定地點，所以沒有地圖可以看。</p>;
  return <WorldBoard view={view} />;
}
