"use client";
import { useEffect, useState, useCallback, useRef, useMemo, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/client";
import { currentSkillValue, SKILL_KEY_BY_ZH, SKILL_ZH_BY_KEY } from "@/lib/game/skills";
import { endingAllowsGrowth } from "@/lib/game/endings";
import { untagQuestion } from "@/lib/game/talk";
import { MYTHOS_SPELLS, MYTHOS_ZH_BY_KEY, MYTHOS_KEY_BY_ZH, MYTHOS_MP_COST, mythosSuccessRate } from "@/lib/game/mythos";
import { CHOICE_COUNT } from "@/lib/ai/gm";
import { coerceLocationGraph, computeExits, locationLabel, locationShortName, prepareLocationTurn, positionOf, type LocationGraph } from "@/lib/game/locations";
import { ChatDrawer } from "@/components/ChatDrawer";
import {
  CharacterSheet, Lightbox, Prose, Sheet, StoryBeat, TeamStrip, diceSteps, isBreak, paragraphsOf, renderInline,
  type Character, type StoryLogEntry,
} from "@/components/RoomUI";
import {
  ArrowDown, ArrowLeft, ArrowUp, Backpack, Brain, Check, ChevronRight, Circle, CircleCheck, Dices, Lock,
  MapPin, Menu, Package, Skull, Sparkles, Swords, TrendingUp, X,
  type LucideIcon,
} from "lucide-react";

interface Room {
  id: string;
  scenario_id: string;
  name: string;
  room_code: string;
  status: string;
  current_round: number;
  current_turn_player_id: string | null;
  host_id: string;
  current_choices: string[] | null;
  current_choices_for_player_id: string | null;
  ending_type: string | null;
  ending_title: string | null;
  ending_summary: string | null;
  objectives: { id: string; text: string; required: boolean }[] | null;
  objective_progress: Record<string, { done: boolean; round: number | null; character: string | null; note?: string | null }> | null;
  location_state: {
    current: string | null;
    status: Record<string, "hidden" | "discovered" | "unlocked">;
    visited: string[];
    evidence_found: string[];
  } | null;
  inventory: { name: string; note?: string; evidence_id?: string | null; round?: number }[] | null;
}


interface RoomPlayer {
  user_id: string;
  character_id: string | null;
  turn_order: number | null;
}

// The ending screen's smaller prose (the room itself uses <Prose>).
function GmText({ content }: { content: string }) {
  return (
    <div className="space-y-2">
      {paragraphsOf(content).map((para, i) => {
        if (isBreak(para)) return <hr key={i} className="fx-divider" />;
        const header = para.match(/^\*\*(.+?)\*\*$/);
        return header
          ? <p key={i} className="text-gold font-semibold text-sm">{renderInline(header[1])}</p>
          : <p key={i} className="text-zinc-300 text-sm leading-relaxed">{renderInline(para)}</p>;
      })}
    </div>
  );
}

// Grouped skill list for the player's skill-picker, mirroring the GM's 3-slot
// suggested-action structure (調查/感知 · 社交/心理 · 行動/風險).
const SKILL_PICKER: { label: string; keys: string[] }[] = [
  { label: "調查和感知", keys: ["spot_hidden", "listen", "library_use", "occult"] },
  { label: "說話和看人", keys: ["persuade", "fast_talk", "charm", "intimidate", "psychology"] },
  { label: "行動和冒險", keys: ["stealth", "lockpick", "drive_auto", "first_aid", "fighting", "firearms"] },
];

// Flavor lines shown while the GM is thinking, BEFORE the first narration token
// streams in (once real prose arrives it takes over). Cosmetic only — they cycle
// on a timer and don't reflect real server phases.
const THINKING_MESSAGES = [
  "主持人正在翻閱筆記…",
  "命運正在低語…",
  "骰子仍在滾動…",
  "迷霧正在散去…",
  "古老的書頁沙沙作響…",
  "陰影正在挪移…",
  "主持人正在傾聽黑暗…",
  "命運之輪緩緩轉動…",
  "燭火搖曳，故事繼續…",
  "遠處傳來低沉的鐘聲…",
  "無形之物正在窺視…",
  "主持人正在編織後續…",
  "空氣中的絲線正在交纏…",
  "星辰正在重新排列…",
  "主持人正在推演接下來的可能…",
  "古神在夢中翻了個身…",
];

// A GM choice may be tagged like "[偵查] <Name> 翻找抽屜".
function splitChoice(choice: string): { tag: string | null; body: string } {
  const m = typeof choice === "string" ? untagQuestion(choice).match(/^\s*[\[【]\s*([^\]】]+?)\s*[\]】]\s*([\s\S]*)$/) : null;
  return m ? { tag: m[1].trim(), body: m[2].trim() || choice } : { tag: null, body: choice };
}

type TextSize = "s" | "m" | "l";
const TEXT_SIZE_KEY = "roomTextSize";

// ─── Ending screen styling ─────────────────────────────────
const PANEL: CSSProperties = {
  background: "linear-gradient(150deg,#1c1813 0%,#13100b 55%,#0f0c08 100%)",
  border: "1px solid #2e2416",
  boxShadow: "0 4px 24px rgba(0,0,0,0.45)",
};

// Parchment surface with an ornate inner frame.
function Panel({ children, className = "", style, frame = "rgba(201,169,110,0.14)" }: {
  children: ReactNode; className?: string; style?: CSSProperties; frame?: string;
}) {
  return (
    <div className={`relative rounded-xl ${className}`} style={{ ...PANEL, ...style }}>
      <div className="absolute inset-[6px] rounded-lg pointer-events-none" style={{ border: `1px solid ${frame}` }} />
      <div className="relative">{children}</div>
    </div>
  );
}

// Small section header with an occult diamond marker.
function PanelHeader({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <span className="text-gold/70 text-sm leading-none">◈</span>
      <h3 className="font-serif text-gold text-sm tracking-wide">{title}</h3>
    </div>
  );
}

export default function RoomPlayPage({ params }: { params: { id: string } }) {
  const router = useRouter();
  const [room, setRoom] = useState<Room | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [storyLog, setStoryLog] = useState<StoryLogEntry[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null);
  const [myCharacter, setMyCharacter] = useState<Character | null>(null);
  const [actionText, setActionText] = useState("");
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [gmThinking, setGmThinking] = useState(false);
  // Live narration text as it streams in from the GM this turn. null = not
  // currently streaming (either idle, or waiting for the first token — the
  // "thinking..." placeholder covers that gap). Cleared once fetchAll() pulls
  // the persisted turn from the DB, so there's never a duplicate/stale copy.
  const [streamingText, setStreamingText] = useState<string | null>(null);
  // Which flavor line is showing while the GM thinks (pre-stream). Cycles on a 2s timer.
  const [thinkingMsgIdx, setThinkingMsgIdx] = useState(0);
  // Evidence/reveal image opened full-size in the lightbox, or null.
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [endingGame, setEndingGame] = useState(false);
  // The one open pop-up, if any.
  const [panel, setPanel] = useState<null | "map" | "items" | "skill" | "menu" | { char: string }>(null);
  const [textSize, setTextSize] = useState<TextSize>("m");
  // True from the moment this player submits until their own fetchAll() has
  // synced the persisted turn. While true, the background 3s poll is skipped so
  // it can't load the persisted gm_response and briefly render it ALONGSIDE the
  // still-visible live streaming box (the "two GM boxes that vanish" flash).
  const streamingRef = useRef(false);
  const storyRef = useRef<HTMLElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  // DOM node of each log entry, so we can open the page at what the player missed.
  const sceneRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevMyTurnRef = useRef(false);
  // Entries that were already there when the page opened. Anything else arrived
  // while the player was watching, so its dice may tumble.
  const firstIdsRef = useRef<Set<string> | null>(null);
  const [locGraph, setLocGraph] = useState<LocationGraph | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem(TEXT_SIZE_KEY);
    if (saved === "s" || saved === "m" || saved === "l") setTextSize(saved);
  }, []);
  function chooseTextSize(size: TextSize) { setTextSize(size); localStorage.setItem(TEXT_SIZE_KEY, size); }

  // Split into LOAD (pure fetch, no state) and APPLY (pure state, no awaits).
  // The end-of-turn handoff needs to swap the streaming text for the persisted
  // row in a SINGLE render — with state writes buried inside the fetch, the
  // narration was hidden the moment the stream ended and only reappeared after
  // several network round-trips, which read as a flicker/reflow.
  type RoomSnapshot = {
    user: { id: string; email: string | null };
    roomData: Room;
    rp: RoomPlayer[];
    chars: Character[];
    logs: StoryLogEntry[];
  };

  const loadAll = useCallback(async (): Promise<RoomSnapshot | null> => {
    const supabase = createClient();
    const user = await currentUser(supabase);
    if (!user) { router.push("/login"); return null; }

    // Independent queries — run them together rather than in sequence.
    const [{ data: roomData }, { data: rp }, { data: chars }, { data: logs }] = await Promise.all([
      supabase.from("rooms").select("*").eq("id", params.id).single(),
      supabase.from("room_players").select("user_id, character_id, turn_order").eq("room_id", params.id),
      supabase.from("characters").select("*").eq("room_id", params.id),
      supabase.from("story_logs").select("*, characters(name)").eq("room_id", params.id)
        .order("created_at", { ascending: true }),
    ]);
    if (!roomData) { router.push("/play/hub"); return null; }

    return {
      user: { id: user.id, email: user.email ?? null },
      roomData,
      rp: rp ?? [],
      chars: (chars ?? []) as Character[],
      logs: (logs as unknown as StoryLogEntry[]) ?? [],
    };
  }, [params.id, router]);

  /** Synchronous — every setState here lands in ONE React render. */
  const applySnapshot = useCallback((d: RoomSnapshot | null) => {
    if (!d) return;
    firstIdsRef.current ??= new Set(d.logs.map((e) => e.id));
    setCurrentUserId(d.user.id);
    setCurrentUserEmail(d.user.email);
    setRoom(d.roomData);
    setRoomPlayers(d.rp);
    setCharacters([...d.chars].sort((a, b) => b.dex - a.dex));
    setMyCharacter(d.chars.find((c) => c.user_id === d.user.id) ?? null);
    setStoryLog(d.logs);
  }, []);

  const fetchAll = useCallback(async () => {
    applySnapshot(await loadAll());
  }, [loadAll, applySnapshot]);

  // SPECTATOR TURN STATE — what the players who are NOT acting should see.
  // Derived purely from the log, so it needs no schema change and no extra
  // request: the acting player's action row is persisted BEFORE narration
  // begins, so "an action with no gm_response after it" means the GM is
  // currently writing. Anything older than STALE_MS is treated as a turn that
  // errored out, so a crashed turn can't leave everyone staring at a spinner
  // forever.
  const SPECTATOR_STALE_MS = 150_000;
  const [nowTick, setNowTick] = useState(() => Date.now());
  const pendingTurn = useMemo(() => {
    for (let i = storyLog.length - 1; i >= 0; i--) {
      const e = storyLog[i];
      if (e.entry_type === "gm_response") return null; // narration already landed
      if (e.entry_type === "action") {
        const age = nowTick - new Date(e.created_at).getTime();
        if (age > SPECTATOR_STALE_MS) return null;
        return { name: e.characters?.name ?? "調查員" };
      }
    }
    return null;
  }, [storyLog, nowTick]);

  // Re-evaluate the staleness cutoff periodically; without this a stuck turn
  // would keep showing "GM is writing" until the next poll changed storyLog.
  useEffect(() => {
    if (!pendingTurn) return;
    const id = setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(id);
  }, [pendingTurn]);

  // Adaptive polling. Normally 3s is plenty, but while ANOTHER player's turn is
  // being narrated the spectators are staring at a "GM is writing" indicator —
  // poll faster so both that indicator and the narration itself land promptly
  // instead of up to 3s late.
  // Any turn mid-narration, regardless of whose turn it now is — the server
  // advances the turn pointer before narrating, so keying this off "not my
  // turn" made the NEXT player (the one waiting to act) poll slowly.
  // The submitting player pauses polling entirely via streamingRef.
  const turnInFlight = !!pendingTurn;
  useEffect(() => {
    fetchAll();
    const interval = setInterval(() => {
      // Skip the poll while THIS player is mid-stream — their own fetchAll at
      // the end of submitAction is the source of truth, and polling here would
      // duplicate the streaming box with the freshly-persisted DB entry.
      if (!streamingRef.current) fetchAll();
    }, turnInFlight ? 1200 : 3000);
    return () => clearInterval(interval);
  }, [fetchAll, turnInFlight]);

  // Cycle the GM "thinking" flavor line every 2s — only while waiting for the
  // FIRST narration token (once prose streams in, that view takes over).
  useEffect(() => {
    if (!gmThinking || streamingText) return;
    setThinkingMsgIdx(Math.floor(Math.random() * THINKING_MESSAGES.length));
    const id = setInterval(() => {
      setThinkingMsgIdx((cur) => {
        if (THINKING_MESSAGES.length <= 1) return cur;
        let next = cur;
        while (next === cur) next = Math.floor(Math.random() * THINKING_MESSAGES.length);
        return next;
      });
    }, 2000);
    return () => clearInterval(id);
  }, [gmThinking, streamingText]);

  // Close a pop-up whenever the turn advances: the exits (or skills) it shows
  // belong to the turn it was opened in, and a stale list invites a tap that no
  // longer means what the player thinks it means.
  useEffect(() => {
    setPanel((p) => (p === "map" || p === "skill" ? null : p));
  }, [room?.id, room?.current_round, room?.current_turn_player_id]);

  // The scenario's location graph is static for the whole game — fetch once.
  useEffect(() => {
    if (!room?.scenario_id) return;
    const supabase = createClient();
    supabase
      .from("scenarios")
      .select("location_graph")
      .eq("id", room.scenario_id)
      .maybeSingle()
      .then(async ({ data }) => {
        let graph = data?.location_graph;
        if (!data) {
          // Draft playtest: only the creator can read the row, so the other
          // players get the map through the room instead.
          const res = await fetch(`/api/rooms/${room.id}/location-graph`).catch(() => null);
          if (res?.ok) graph = (await res.json().catch(() => null))?.location_graph;
          else console.error(`[room] map lookup failed (HTTP ${res?.status ?? "network"})`);
        }
        setLocGraph(coerceLocationGraph(graph));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.scenario_id]);

  // ─── Scrolling ─────────────────────────────────────────────────────────────
  // The player controls the scroll position. We only follow NEW LOG ENTRIES, and
  // only when they were already at the end. Deliberately not on every streamed
  // token: pinning to the bottom yanked the page a line at a time while the
  // player was still reading the paragraph above.
  const measureEnd = useCallback(() => {
    const el = storyRef.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 90);
  }, []);
  const scrollToEnd = useCallback((behavior: ScrollBehavior = "smooth") => {
    storyRef.current?.scrollTo({ top: storyRef.current.scrollHeight, behavior });
  }, []);
  // ─── Dice first, then what came of it ───────────────────────────────────────
  // The newest action plays its throw once, if it arrived while I was watching.
  // Everything after it (wounds, items, the narration) waits until the dice have
  // landed, or it would give the result away.
  const [rolledIds, setRolledIds] = useState<ReadonlySet<string>>(new Set());
  const [shock, setShock] = useState("");
  const lastAct = storyLog.reduce((at, e, i) => (e.entry_type === "action" ? i : at), -1);
  const rollingId = lastAct >= 0 && firstIdsRef.current && !firstIdsRef.current.has(storyLog[lastAct].id) && !rolledIds.has(storyLog[lastAct].id)
    && diceSteps(storyLog[lastAct].roll_result).length > 0 ? storyLog[lastAct].id : null;
  const shownLog = rollingId ? storyLog.slice(0, lastAct + 1) : storyLog;
  const finishRoll = useCallback((id: string) => setRolledIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id))), []);
  useEffect(() => {
    if (!shock) return;
    const t = setTimeout(() => setShock(""), 1600);
    return () => clearTimeout(t);
  }, [shock]);

  const lastEntryId = shownLog[shownLog.length - 1]?.id;
  const wasRollingRef = useRef<string | null>(null);
  useEffect(() => {
    const rolled = wasRollingRef.current;
    wasRollingRef.current = rollingId;
    if (rolled && !rollingId) {
      // The dice just folded into one line and the narration (maybe already
      // paragraphs long) starts under it: stay at its beginning, not its end.
      const box = storyRef.current, el = sceneRefs.current.get(rolled);
      if (box && el && el.offsetTop - 14 < box.scrollTop) box.scrollTo({ top: el.offsetTop - 14 });
      return;
    }
    if (atBottom) scrollToEnd("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastEntryId, gmThinking, rollingId]);

  // Streaming text, late choices and images all grow the page without a scroll
  // event, which would leave the 往下 button hidden precisely while content runs
  // off below. Re-measure on any size change. Measures only; never scrolls.
  const roomReady = !!room;
  useEffect(() => {
    if (!roomReady || !columnRef.current || !storyRef.current) return;
    const watch = new ResizeObserver(measureEnd);
    watch.observe(columnRef.current);
    watch.observe(storyRef.current);
    return () => watch.disconnect();
  }, [roomReady, measureEnd]);

  // NOTE the !pendingTurn guard: the server advances the turn pointer BEFORE it
  // generates the previous turn's narration, so without it we would move the
  // page while that scene was still being written.
  const myTurnActive =
    !!room && room.current_turn_player_id === currentUserId && !pendingTurn;

  // With other players between my turns, what I missed starts at the first
  // action after my own last one. That entry gets the 你上次行動之後 divider.
  const [myLastActionId, missedFromId] = useMemo(() => {
    const acts = storyLog.filter((e) => e.entry_type === "action");
    let mine = -1;
    acts.forEach((e, i) => { if (myCharacter && e.character_id === myCharacter.id) mine = i; });
    return [acts[mine]?.id ?? null, (mine >= 0 && myTurnActive && acts[mine + 1]?.id) || null];
  }, [storyLog, myCharacter, myTurnActive]);

  // When the turn swings back to me, move the page there, so I don't have to
  // hunt for where I left off. (If everything fits, the choices show as well.)
  // On opening the room, also start at my last action if nobody acted since,
  // or at the newest line if it is someone else's turn.
  const openedRef = useRef(false);
  useEffect(() => {
    if (!roomReady) return;
    const was = prevMyTurnRef.current, opening = !openedRef.current;
    prevMyTurnRef.current = myTurnActive;
    openedRef.current = true;
    if (!opening && (!myTurnActive || was)) return;
    const id = myTurnActive ? missedFromId ?? (opening ? myLastActionId : null) : null;
    // Nobody acted in between: I am still reading my own scene, so stay put.
    if (!opening && !id) return;
    const place = (behavior: ScrollBehavior) => {
      const box = storyRef.current, el = id ? sceneRefs.current.get(id) : null;
      box?.scrollTo({ top: el ? el.offsetTop - 14 : box.scrollHeight, behavior });
      return box?.scrollTop ?? 0;
    };
    if (!opening) { place("smooth"); return; }
    // The story font arrives late on a first visit and moves every line; place
    // the page again then, unless the player has already scrolled.
    const at = place("auto");
    document.fonts?.ready.then(() => { if (Math.abs((storyRef.current?.scrollTop ?? 0) - at) < 2) place("auto"); });
  }, [roomReady, myTurnActive, missedFromId, myLastActionId]);

  async function initializeTurns() {
    if (!room || initializing) return;
    setInitializing(true);

    if (characters.length === 0) { setInitializing(false); return; }

    try {
      const res = await fetch(`/api/rooms/${room.id}/init-turns`, {
        method: "POST",
      });
      if (!res.ok) {
        const j = await res.json().catch((parseErr) => {
          console.error("[rooms/page] failed to parse init-turns error response:", parseErr);
          return null;
        });
        window.alert(j?.error ?? "初始化行動順序失敗，請稍後再試。");
        setInitializing(false);
        return;
      }
      // Only short-circuit when the opening scene is already present; if turns
      // were initialized earlier but /api/gm/opening failed or was interrupted,
      // fall through so the host's retry generates the opening cleanly.
      const ok = await res.json().catch((parseErr) => {
        console.error("[rooms/page] failed to parse init-turns response:", parseErr);
        return null;
      });
      const alreadyHasOpening = storyLog.some((e) => e.entry_type === "gm_response");
      if (ok?.alreadyInitialized && alreadyHasOpening) {
        await fetchAll();
        setInitializing(false);
        return;
      }
    } catch (err) {
      console.error("[rooms/page] init-turns request failed:", err);
      window.alert("網路錯誤，無法初始化行動順序。");
      setInitializing(false);
      return;
    }

    await fetchAll();

    // GM generates the opening scene
    setGmThinking(true);
    try {
      const res = await fetch("/api/gm/opening", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId: room.id }),
      });
      if (!res.ok) {
        console.error("[rooms/page] opening scene request returned status", res.status);
      }
    } catch (err) {
      console.error("[rooms/page] opening scene request failed:", err);
      // non-blocking
    }

    // Same atomic handoff as submitAction: load first, then drop the thinking
    // indicator in the same commit as the opening scene appearing — otherwise
    // there is a blank gap for the length of the fetch.
    const snapshot = await loadAll();
    applySnapshot(snapshot);
    setGmThinking(false);
    setInitializing(false);
  }

  async function submitAction(text?: string, skill?: string | null, moveToNodeId?: string) {
    const finalText = (text ?? actionText).trim();
    if (!finalText || !room || !myCharacter || !currentUserId) return;
    // An explicit per-call skill wins; otherwise use the manually-picked skill.
    const forcedSkill = skill !== undefined ? skill : selectedSkill;
    setSubmitting(true);
    streamingRef.current = true; // pause background polling for the duration
    setAtBottom(true); // follow my own action onto the page
    setActionText("");
    setSelectedSkill(null);

    // All game state changes (action save, turn advance, GM response) happen
    // server-side. The route streams the GM's narration back as NDJSON (one
    // JSON object per line: {type:"delta",text} while narrating, then a single
    // {type:"done",...} or {type:"error",...} at the end) so the player sees
    // the story appear token-by-token instead of staring at "thinking..." for
    // the whole turn.
    setGmThinking(true);
    setStreamingText("");
    // Set when the server could not finish the turn and put everything back.
    let undone: string | null = null;
    try {
      const res = await fetch("/api/gm/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: room.id,
          actionText: finalText,
          moveToNodeId,
          expectedRound: room.current_round,
          forcedSkill: forcedSkill ?? null,
        }),
      });
      // A refusal (e.g. a Mythos cast blocked: no MP / no target) is a plain
      // JSON error BEFORE any game write — the turn was NOT consumed. Restore
      // the input so the player can adjust and resend.
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        if (j?.error) window.alert(j.error);
        setActionText(finalText);
        setSelectedSkill(forcedSkill ?? null);
        setGmThinking(false);
        setStreamingText(null);
        setSubmitting(false);
        streamingRef.current = false;
        return;
      }
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        let buf = "";
        let live = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            try {
              const evt = JSON.parse(line);
              if (evt.type === "prelude" && Array.isArray(evt.rows)) {
                // Variant B: the mechanics (action + dice, 📍 travel, 📦 items,
                // SAN, unlocks) arrive BEFORE the narration. Render them now so
                // the player sees the move + 檢定 first, then the GM prose
                // streams in below. Supabase returns the characters join as an
                // array for the typed relation — normalize to { name }.
                const rows: StoryLogEntry[] = evt.rows.map((r: any) => ({
                  ...r,
                  characters: Array.isArray(r.characters) ? (r.characters[0] ?? null) : (r.characters ?? null),
                }));
                setStoryLog((prev) => {
                  const have = new Set(prev.map((e) => e.id));
                  const fresh = rows.filter((r) => !have.has(r.id));
                  return fresh.length ? [...prev, ...fresh] : prev;
                });
              } else if (evt.type === "delta" && typeof evt.text === "string") {
                live += evt.text;
                setStreamingText(live);
              } else if (evt.type === "error" && evt.retry) {
                undone = evt.error;
              }
              // "done" and other "error" events carry the same info fetchAll()
              // will pick up from the DB right after — nothing to do here.
            } catch {
              // Malformed line — ignore and keep reading; fetchAll() below is
              // the source of truth regardless.
            }
          }
        }
      }
    } catch {
      // non-blocking — fetchAll() below still syncs whatever the server
      // actually persisted, even if the stream connection itself hiccuped.
    }
    // ATOMIC HANDOFF. Keep the streamed narration on screen while the persisted
    // copy loads, then swap both in one synchronous block so React commits a
    // single render. Clearing gmThinking BEFORE the fetch (as this used to do)
    // unmounted the text and left a blank gap for the whole round-trip, so the
    // scene visibly vanished and popped back in.
    const snapshot = await loadAll();
    applySnapshot(snapshot);   // the real gm_response row is now in storyLog…
    setStreamingText(null);    // …so the live copy can go in the same commit
    setGmThinking(false);
    setSubmitting(false);
    streamingRef.current = false; // resume background polling
    if (undone) {
      // Nothing was spent: hand the words back so it can be sent again. A walk
      // came from the 移動 button, which is still there.
      if (!moveToNodeId) {
        setActionText(finalText);
        setSelectedSkill(forcedSkill ?? null);
      }
      window.alert(undone);
    }
  }

  // Pull the skill out of the tag so the roll matches it, and leave the tag out
  // of the action text we submit.
  function submitChoice(choice: string) {
    if (typeof choice !== "string" || !choice.trim()) return;
    const { tag, body } = splitChoice(choice);
    // Mythos tags map too — otherwise a clicked 「[萎縮術]」 choice would
    // submit as free text and cast nothing (the server double-checks
    // ownership/MP and refuses harmlessly if this actor can't cast it).
    submitAction(body, tag ? SKILL_KEY_BY_ZH[tag] ?? MYTHOS_KEY_BY_ZH[tag] ?? null : null);
  }

  async function endGame() {
    if (!room || !window.confirm("確定要結束這場冒險嗎？此操作無法撤銷。")) return;
    setEndingGame(true);
    try {
      const res = await fetch(`/api/rooms/${room.id}/end`, {
        method: "POST",
      });
      if (!res.ok) {
        const j = await res.json().catch((parseErr) => {
          console.error("[rooms/page] failed to parse end error response:", parseErr);
          return null;
        });
        window.alert(j?.error ?? "結束遊戲失敗，請稍後再試。");
        setEndingGame(false);
        return;
      }
    } catch (err) {
      console.error("[rooms/page] end game request failed:", err);
      window.alert("網路錯誤，無法結束遊戲。");
      setEndingGame(false);
      return;
    }
    await fetchAll();
    setEndingGame(false);
  }

  if (!room) return <div className="text-center text-zinc-400 py-20">載入房間中...</div>;

  // Ending screen
  if (room.status === "completed") {
    return <EndingScreen room={room} storyLog={storyLog} onGrowth={() => router.push(`/rooms/${room.id}/growth`)} onHub={() => router.push("/play/hub")} onScenarios={() => router.push("/scenarios")} onDashboard={() => router.push("/dashboard")} />;
  }

  const iAmDown = (myCharacter?.hp ?? 1) <= 0;
  const iAmInsane = (myCharacter?.san ?? 1) <= 0;
  const iAmDead = iAmDown || iAmInsane;
  // A dead/insane character cannot act; the turn flow skips them server-side.
  // The server advances current_turn_player_id BEFORE generating the previous
  // turn's narration, so being "the current player" is not enough to act: the
  // last scene may still be mid-write. Acting then would start a second,
  // concurrent turn on top of an incomplete one. `pendingTurn` closes that
  // window (it clears the moment the gm_response row lands). `gmThinking`
  // means it is MY OWN submit in flight, which submitAction already guards.
  const turnIsResolving = !!pendingTurn && !gmThinking;
  const isMyTurn =
    room.current_turn_player_id === currentUserId && !iAmDead && !turnIsResolving;
  // Choices must belong to the current turn player — guards against stale one-turn-lag choices
  const choicesAreForMe = room.current_choices_for_player_id === currentUserId;
  const sortedByDex = [...characters].sort((a, b) => b.dex - a.dex);
  const currentTurnChar = sortedByDex.find((c) => c.user_id === room.current_turn_player_id);
  const allHaveChars = roomPlayers.length > 0 && roomPlayers.every((p) => p.character_id);
  const needsInit = room.status === "in_progress" && room.current_round === 0 && allHaveChars;
  const hasOpeningGm = storyLog.some((e) => e.entry_type === "gm_response");
  const needsOpeningRetry =
    room.status === "in_progress" &&
    room.current_round === 1 &&
    !hasOpeningGm &&
    !storyLog.some((e) => e.entry_type === "action") &&
    !gmThinking;
  const hasStarted = room.current_round > 0;

  // Server-authoritative exits from MY character's own node (split-party: each
  // character stands somewhere; positionOf falls back to the legacy party
  // position for old rooms). Same math as the GM prompt.
  //
  // Computed ONCE here because several surfaces need it — the place list, the
  // 去別的地方 choice and the header. Recomputing per surface would let
  // them disagree about where you can go, which is the worst possible bug in a
  // control that moves your character.
  const travel = locGraph ? (() => {
    const { state: ls } = prepareLocationTurn(locGraph, room.location_state, characters, room.current_round, (room as any).objective_progress ?? {});
    const myNode = myCharacter ? positionOf(ls, myCharacter.id, locGraph) : ls.current;
    return { ls, myNode, exits: computeExits(locGraph, ls, myNode),
      label: (node: LocationGraph["nodes"][number]) => locationLabel(node, locGraph, ls, myNode) };
  })() : null;

  // Offer travel only when there is somewhere to actually go.
  const canMove = (travel?.exits.open.length ?? 0) > 0;

  // ─── What the room shows ───────────────────────────────────────────────────
  const label = (id: string | null | undefined) => {
    const node = id ? locGraph?.nodes.find((n) => n.id === id) : null;
    return node && travel ? travel.label(node) : null;
  };
  const myNode = locGraph?.nodes.find((n) => n.id === travel?.myNode);
  const myRegion = myNode?.container ? locGraph?.containers.find((c) => c.id === myNode.container) : null;
  const here = label(travel?.myNode);
  const elsewhere = travel && locGraph
    ? characters.filter((c) => c.id !== myCharacter?.id)
      .map((c) => ({ name: c.name, node: positionOf(travel.ls, c.id, locGraph) }))
      .filter((tm) => tm.node && tm.node !== travel.myNode && label(tm.node))
    : [];
  const narrating = gmThinking || !!pendingTurn;
  // Not started, or the opening scene still has to be written: the host gets a button.
  const canStart = (needsInit || needsOpeningRetry) && room.host_id === currentUserId;
  // Acting before the opening exists would lock it out for good, so the host retries first.
  const canAct = isMyTurn && !submitting && !canStart;
  const activeChar = hasStarted ? currentTurnChar : undefined;
  const turnText = !hasStarted ? "還沒開始"
    : narrating ? "主持人說故事中"
    : canStart ? "開場還沒寫好"
    : isMyTurn ? "輪到你了"
    : iAmDead ? "你在旁觀"
    : currentTurnChar ? `等${currentTurnChar.name}行動` : "等待中";
  const choices = isMyTurn && choicesAreForMe ? (room.current_choices ?? []).slice(0, CHOICE_COUNT) : [];
  const showChoices = canAct && !gmThinking && !rollingId && hasStarted && (choices.length > 0 || canMove);
  const inventory = room.inventory ?? [];
  const spells = MYTHOS_SPELLS.filter((s) => myCharacter?.mythos_skills?.includes(s.key));
  const skillName = (key: string) => SKILL_ZH_BY_KEY[key] ?? MYTHOS_ZH_BY_KEY[key] ?? key;
  const mySkill = (key: string) =>
    myCharacter ? currentSkillValue(key, myCharacter.skills, { dex: myCharacter.dex, app: myCharacter.app }) : 0;
  const goTo = (node: LocationGraph["nodes"][number]) => { setPanel(null); submitAction(travel!.label(node), null, node.id); };
  const pickSkill = (key: string | null) => { setSelectedSkill(key); setPanel(null); };

  const places = travel && (
    <>
      {elsewhere.length > 0 && <p className="text-[13px] text-zinc-400 mb-3">{elsewhere.map((tm) => `${tm.name}在${label(tm.node)}`).join("，")}。</p>}
      {travel.exits.open.length + travel.exits.locked.length === 0 && <p className="text-sm text-zinc-400">還不知道有什麼地方可以去。</p>}
      <ul className="grid gap-2">
        {travel.exits.open.map((n) => {
          const seen = travel.ls.visited.includes(n.id);
          return (
            <li key={n.id}>
              <button type="button" disabled={!canAct} onClick={() => goTo(n)} title={n.name} className="rm-row-btn">
                <MapPin size={16} className="text-gold shrink-0" /><span className="flex-1 min-w-0 truncate">{travel.label(n)}</span>
                <span className={`shrink-0 text-[13px] ${seen ? "text-zinc-400" : "text-gold-light"}`}>{seen ? "去過" : "沒去過"}</span>
              </button>
            </li>
          );
        })}
        {travel.exits.locked.map((n) => (
          <li key={n.id} className="flex items-center gap-3 px-3.5 py-2 text-sm text-zinc-400">
            <Lock size={15} className="shrink-0" /><span className="min-w-0 truncate">{travel.label(n)}</span><span className="ml-auto shrink-0 text-[13px]">進不去</span>
          </li>
        ))}
      </ul>
    </>
  );

  const items = inventory.length > 0 ? (
    <ul className="grid gap-2">
      {inventory.map((it, i) => (
        <li key={`${it.name}-${i}`} className="flex items-start gap-3 text-sm text-zinc-200">
          <Package size={16} className="text-gold mt-0.5 shrink-0" /><span className="min-w-0 break-words">{it.name}{it.note && <span className="block text-[13px] text-zinc-400">{it.note}</span>}</span>
        </li>
      ))}
    </ul>
  ) : <p className="text-sm text-zinc-400">還沒有物品。</p>;

  // Objectives are GM-internal — this checklist is for the site owner only.
  const objectives = currentUserEmail === "kingtingtai@gmail.com" && (room.objectives?.length ?? 0) > 0 && (
    <>
      <h3 className="rm-h3">任務目標（只有你看得到）</h3>
      <ul className="grid gap-2">
        {room.objectives!.map((obj) => {
          const prog = room.objective_progress?.[obj.id], done = prog?.done === true;
          return (
            <li key={obj.id} className={`flex items-start gap-3 text-sm ${done ? "text-zinc-400" : "text-zinc-200"}`}>
              {done ? <CircleCheck size={16} className="text-gold mt-0.5 shrink-0" /> : <Circle size={16} className="text-zinc-400 mt-0.5 shrink-0" />}
              <span className="min-w-0">{obj.text}{done && prog?.character && <span className="block text-[13px]">由{prog.character}完成</span>}</span>
            </li>
          );
        })}
      </ul>
    </>
  );

  const openChar = panel && typeof panel === "object" ? sortedByDex.find((c) => c.id === panel.char) : null;

  return (
    <div className={`rm rm-size-${textSize}`}>
      <header className="rm-top">
        <button type="button" className="icon-btn is-bare" aria-label="回遊戲大廳" onClick={() => router.push("/play/hub")}><ArrowLeft size={21} /></button>
        <div className="min-w-0 flex-1">
          <h1 className="font-serif font-black text-[#f0e6cf] text-[17px] truncate leading-tight">{here ?? room.name}</h1>
          <p className="text-[13px] text-zinc-400 truncate" aria-live="polite">
            {hasStarted && `第 ${room.current_round} 回合，`}<span className={isMyTurn && !narrating && hasStarted ? "text-gold-light font-bold" : ""}>{turnText}</span>
          </p>
        </div>
        {/* Out-of-character player chat (the GM never sees it) */}
        <ChatDrawer roomId={params.id} currentUserId={currentUserId}
          authorName={myCharacter?.name ?? currentUserEmail?.split("@")[0] ?? "玩家"} />
        <button type="button" className="icon-btn is-bare" aria-label="選單" onClick={() => setPanel("menu")}><Menu size={21} /></button>
      </header>

      <aside className="rm-rail">
        {sortedByDex.length > 0 && <TeamStrip team={sortedByDex} meId={myCharacter?.id} activeId={activeChar?.id} onOpen={(id) => setPanel({ char: id })} />}
        {places && <section className="rm-rail-more"><h2 className="rm-h3">可以去的地方</h2>
          {canAct && canMove && <p className="text-[13px] text-zinc-400 -mt-1 mb-3">點了就出發，會用掉這次行動。</p>}{places}</section>}
        <section className="rm-rail-more"><h2 className="rm-h3">隊伍物品</h2>{items}</section>
        {objectives && <section className="rm-rail-more">{objectives}</section>}
      </aside>

      <main className="rm-story" ref={storyRef} onScroll={measureEnd}>
        <div className={`rm-column ${shock}`} ref={columnRef}>
          {storyLog.length === 0 && !gmThinking && (
            <p className="text-center text-zinc-400 mt-16">
              {needsInit ? "大家都準備好了。" : needsOpeningRetry ? "開場故事還沒寫出來，請房主再試一次。" : "等大家選好調查員，故事就會開始。"}
            </p>
          )}
          {shownLog.map((entry) => (
            <div key={entry.id} className={`rm-beat rm-beat-${entry.entry_type}`}
              ref={(el) => { if (el) sceneRefs.current.set(entry.id, el); else sceneRefs.current.delete(entry.id); }}>
              {entry.id === missedFromId && <p className="rm-since">你上次行動之後</p>}
              <StoryBeat entry={entry} who={characters.find((c) => c.id === entry.character_id)} isMe={!!myCharacter && entry.character_id === myCharacter.id}
                rolling={entry.id === rollingId} onRolled={() => finishRoll(entry.id)}
                onVerdict={(s) => { if (s.mood === "fumble") setShock(s.look === "nerve" ? "is-reeling" : "is-shaken"); }} onZoom={setLightboxSrc} />
            </div>
          ))}

          {storyLog.length > 0 && needsOpeningRetry && canStart && !initializing && (
            <p className="text-center text-zinc-400 mt-10">主持人暫時沒有回應，開場故事還沒寫出來。<br />請按下面的按鈕再試一次。</p>
          )}

          {gmThinking && !rollingId && (streamingText
            ? <div className="rm-beat"><Prose content={streamingText} typing /></div>
            : <Hush>{THINKING_MESSAGES[thinkingMsgIdx] ?? "主持人思考中…"}</Hush>)}

          {/* GM IS NARRATING — shown to everyone except the player who
              submitted (they get the live streaming text instead).
              NOT gated on isMyTurn: the server advances current_turn_player_id
              BEFORE it generates the narration, so the *next* player already
              sees the turn as theirs while the previous scene is still being
              written. Gating this on !isMyTurn made it invisible to exactly the
              person most likely to be staring at the screen. */}
          {pendingTurn && !gmThinking && !rollingId && hasStarted && <Hush>主持人正在說{pendingTurn.name}的這一段</Hush>}

          {hasStarted && iAmDead && !rollingId && (
            <p className="rm-fallen">
              {iAmInsane && !iAmDown ? <Brain size={26} strokeWidth={1.5} aria-hidden /> : <Skull size={26} strokeWidth={1.5} aria-hidden />}
              {myCharacter?.name ?? "你的調查員"}{iAmInsane && !iAmDown ? "的精神崩潰了。" : "倒下了。"}
              <span>你不能再行動，但可以繼續看故事，也可以和隊友聊天。</span>
            </p>
          )}

          {/* WAITING ON A HUMAN — the active player has not chosen yet. */}
          {!narrating && !rollingId && !isMyTurn && hasStarted && currentTurnChar && currentTurnChar.id !== myCharacter?.id && (
            <Hush>{currentTurnChar.name}正在想要做什麼</Hush>
          )}

          {showChoices && (
            <section className="rm-choose" aria-label="選擇行動">
              <h2 className="font-serif font-black text-gold-light text-xl">你要做什麼？</h2>
              {choices.map((c, i) => {
                // "[技能] 行動": the tag becomes a label with MY value next to it.
                const { tag, body } = splitChoice(c), key = tag ? SKILL_KEY_BY_ZH[tag] : null;
                const odds = key ? mySkill(key) : tag && MYTHOS_KEY_BY_ZH[tag] ? `${mythosSuccessRate(myCharacter?.cthulhu_knowledge)}%` : null;
                return (
                  <button key={i} type="button" className="rm-choice" onClick={() => submitChoice(c)}>
                    <span className="flex-1 min-w-0">{body}</span>{tag && <span className="rm-choice-skill">{tag} {odds !== null && <b>{odds}</b>}</span>}
                  </button>
                );
              })}
              {/* Travel is always one tap away instead of depending on the GM
                  happening to suggest it — but only when there IS a way out. */}
              {canMove && (
                <button type="button" className="rm-choice" onClick={() => setPanel("map")}>
                  <span className="flex-1">去別的地方</span><span className="rm-choice-skill">{travel!.exits.open.length} 個地點 <ChevronRight size={15} className="inline -mr-1 align-[-2px]" aria-hidden /></span>
                </button>
              )}
            </section>
          )}
        </div>
        {!atBottom && <button type="button" className="rm-to-end" onClick={() => scrollToEnd()}><ArrowDown size={16} />{showChoices ? "往下選行動" : "看最新"}</button>}
      </main>

      <footer className="rm-dock">
        <div className="rm-column">
          {canStart ? (
            <button type="button" className="rm-start" onClick={initializeTurns} disabled={initializing}>
              {initializing ? "主持人準備中..." : needsOpeningRetry ? "重新產生開場故事" : "開始冒險"}
            </button>
          ) : !hasStarted ? (
            roomPlayers.some((p) => p.user_id === currentUserId && !p.character_id)
              ? <button type="button" className="rm-start" onClick={() => router.push(`/rooms/${params.id}/select-card`)}>選擇調查員</button>
              : <p className="text-center text-sm text-zinc-400 py-3">{allHaveChars ? "等房主開始..." : "等其他玩家選調查員..."}</p>
          ) : (
            <>
              <div className="flex gap-2 mb-2">
                <button type="button" className={`rm-chip ${selectedSkill ? "is-on" : ""}`} disabled={!canAct} onClick={() => setPanel("skill")}>
                  <Dices size={16} />{selectedSkill ? skillName(selectedSkill) : "技能：自動"}
                </button>
                {travel && <button type="button" className="rm-chip lg:hidden" onClick={() => setPanel("map")}><MapPin size={16} />地點</button>}
                <button type="button" className="rm-chip lg:hidden" onClick={() => setPanel("items")}><Backpack size={16} />物品 {inventory.length}</button>
              </div>
              {/* A real form: Enter while a Chinese IME is composing does not submit. */}
              <form className="rm-say" onSubmit={(e) => { e.preventDefault(); if (canAct) submitAction(); }}>
                <input value={actionText} onChange={(e) => setActionText(e.target.value)} disabled={!canAct} aria-label="輸入你的行動"
                  placeholder={iAmDead ? "你不能再行動" : narrating ? "主持人說完就能繼續" : isMyTurn ? "或是自己寫：我想..." : `現在是${currentTurnChar?.name ?? "隊友"}的回合`} />
                <button type="submit" disabled={!canAct || !actionText.trim()} aria-label="送出行動"><ArrowUp size={22} strokeWidth={2.6} /></button>
              </form>
            </>
          )}
        </div>
      </footer>

      {panel === "map" && places && (
        <Sheet title="去哪裡？" onClose={() => setPanel(null)}>
          <p className="text-sm text-zinc-300 mb-4">
            {here && `你在${myRegion ? `${locationShortName(myRegion.name)}的` : ""}${here}。`}{canAct ? canMove && "選一個地方，會用掉這次行動。" : "輪到你的時候才能移動。"}
          </p>
          {places}
        </Sheet>
      )}
      {panel === "items" && <Sheet title="隊伍物品" onClose={() => setPanel(null)}>{items}</Sheet>}
      {panel === "skill" && canAct && (
        <Sheet title="用哪個技能？" onClose={() => setPanel(null)}>
          <button type="button" className={`rm-row-btn mb-5 ${selectedSkill === null ? "is-on" : ""}`} onClick={() => pickSkill(null)}>
            <Sparkles size={16} className="text-gold" /><span className="flex-1">自動，看我寫什麼來決定</span>{selectedSkill === null && <Check size={17} className="text-gold-light" />}
          </button>
          {/* 禁咒 — shown ONLY when this card has Mythos spells bound. */}
          {spells.length > 0 && (
            <div className="mb-5 grid gap-2"><h3 className="rm-h3 !mb-0.5">禁咒</h3>
              {spells.map((s) => {
                const noMp = (myCharacter?.mp ?? 0) < MYTHOS_MP_COST;
                return (
                  <button key={s.key} type="button" disabled={noMp} className={`rm-row-btn ${selectedSkill === s.key ? "is-on" : ""}`} onClick={() => pickSkill(s.key)}>
                    <span className="flex-1 min-w-0 text-[#c9b0e0]">{s.zh}<span className="block text-[13px] text-zinc-400">{s.desc}</span>
                      <span className="block text-[13px] text-zinc-400">{noMp ? `魔力不足，需要 ${MYTHOS_MP_COST}` : `成敗都會消耗 ${MYTHOS_MP_COST} 魔力和 1 到 4 理智`}</span></span>
                    <b className="tabular-nums text-[#c9b0e0]">{mythosSuccessRate(myCharacter?.cthulhu_knowledge)}%</b>
                  </button>
                );
              })}
            </div>
          )}
          {SKILL_PICKER.map((group) => (
            <div key={group.label} className="mb-5"><h3 className="rm-h3">{group.label}</h3>
              <div className="grid grid-cols-2 gap-2">
                {group.keys.map((key) => (
                  <button key={key} type="button" className={`rm-row-btn ${selectedSkill === key ? "is-on" : ""}`} onClick={() => pickSkill(key)}>
                    <span className="flex-1 truncate">{skillName(key)}</span><b className="tabular-nums text-gold-light">{mySkill(key)}</b>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Sheet>
      )}
      {panel === "menu" && (
        <Sheet title={room.name} onClose={() => setPanel(null)}>
          <p className="text-sm text-zinc-300 mb-6">房間代碼 <b className="font-mono text-lg text-gold-light tracking-widest ml-1">{room.room_code}</b></p>
          <h3 className="rm-h3">字的大小</h3>
          <div role="group" aria-label="字的大小" className="rm-seg">
            {([["s", "小"], ["m", "中"], ["l", "大"]] as const).map(([k, t]) => <button key={k} type="button" aria-pressed={textSize === k} onClick={() => chooseTextSize(k)}>{t}</button>)}
          </div>
          {objectives && <div className="mt-7">{objectives}</div>}
          {room.host_id === currentUserId && hasStarted && (
            <div className="mt-7">
              <button type="button" className="rm-end-btn" onClick={endGame} disabled={endingGame}>{endingGame ? "結束中..." : "結束遊戲"}</button>
              <p className="text-[13px] text-zinc-400 mt-2">只有房主看得到這個按鈕，按下會先再問一次。</p>
            </div>
          )}
        </Sheet>
      )}
      {openChar && (
        <CharacterSheet c={openChar} order={sortedByDex.indexOf(openChar) + 1} onClose={() => setPanel(null)}
          place={travel && locGraph ? label(positionOf(travel.ls, openChar.id, locGraph)) : null} />
      )}
      {lightboxSrc && <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />}
    </div>
  );
}

const Hush = ({ children }: { children: ReactNode }) => (
  <p className="rm-hush"><span className="gm-dots" aria-hidden><i className="gm-dot" /><i className="gm-dot" /><i className="gm-dot" /></span><span>{children}</span></p>
);

// ─── Ending Screen ────────────────────────────────────────────────────────────

const ENDING_META: Record<string, { icon: LucideIcon; badge: string; accent: string; glow: string }> = {
  // Canonical ending types (lib/game/endings.ts).
  victory: { icon: Sparkles, badge: "勝利結局", accent: "#c9a96e", glow: "rgba(201,169,110,0.45)" },
  neutral: { icon: TrendingUp, badge: "中立結局", accent: "#fdba74", glow: "rgba(253,186,116,0.40)" },
  failure: { icon: X, badge: "失敗",     accent: "#fca5a5", glow: "rgba(252,165,165,0.40)" },
  // Legacy values kept for rooms completed before the type rename.
  best:    { icon: Sparkles, badge: "最佳結局", accent: "#c9a96e", glow: "rgba(201,169,110,0.45)" },
  normal:  { icon: CircleCheck, badge: "勝利",     accent: "#6ee7b7", glow: "rgba(110,231,183,0.40)" },
  bad:     { icon: TrendingUp, badge: "苦甜結局", accent: "#fdba74", glow: "rgba(253,186,116,0.40)" },
};

function EndingScreen({
  room, storyLog, onGrowth, onHub, onScenarios, onDashboard,
}: {
  room: Room;
  storyLog: StoryLogEntry[];
  onGrowth: () => void;
  onHub: () => void;
  onScenarios: () => void;
  onDashboard: () => void;
}) {
  const hasEnding = !!room.ending_title;
  const meta = ENDING_META[room.ending_type ?? ""] ?? ENDING_META.normal;
  const canGrow = endingAllowsGrowth(room.ending_type);
  const accent = hasEnding ? meta.accent : "#c9a96e";
  const glow = hasEnding ? meta.glow : "rgba(201,169,110,0.40)";

  return (
    <>
    {/* Faint occult texture behind the ending */}
    <div className="fixed inset-0 -z-10 pointer-events-none opacity-[0.04]" aria-hidden
      style={{ backgroundImage: "radial-gradient(circle, #c9a96e 1px, transparent 1px)", backgroundSize: "42px 42px" }} />
    <div className="flex flex-col items-center justify-start min-h-[70vh] gap-6 py-10 max-w-2xl mx-auto">
      {/* Icon + type badge */}
      <div className="flex flex-col items-center gap-3">
        <div className="relative w-16 h-16 rounded-full flex items-center justify-center text-3xl"
          style={{ background: "linear-gradient(150deg,#1c1813,#0f0c08)", border: `2px solid ${glow}`, color: accent, boxShadow: `0 0 28px ${glow}` }}>
          <div className="absolute inset-[4px] rounded-full pointer-events-none" style={{ border: `1px solid ${glow}` }} />
          {hasEnding ? <meta.icon size={28} strokeWidth={2} /> : <Swords size={28} strokeWidth={2} />}
        </div>
        {hasEnding && (
          <span className="text-xs px-3 py-1 rounded-full font-semibold uppercase tracking-wider"
            style={{ background: "rgba(20,16,11,0.8)", border: `1px solid ${glow}`, color: accent }}>
            {meta.badge}
          </span>
        )}
      </div>

      {/* Title + room name */}
      <div className="text-center">
        <h1 className="font-serif text-3xl mb-1.5" style={{ color: accent, letterSpacing: "0.04em" }}>
          {hasEnding ? room.ending_title : "冒險結束"}
        </h1>
        <p className="text-zinc-500 text-sm">
          <span className="text-gold">{room.name}</span> 的故事已結束。
        </p>
      </div>

      {/* Ending summary — ~300-word epilogue */}
      {room.ending_summary && (
        <Panel className="w-full p-6" frame={glow}>
          <div className="max-h-[22rem] overflow-y-auto pr-1 leading-relaxed">
            <GmText content={room.ending_summary} />
          </div>
        </Panel>
      )}

      {/* Story log (last 10 non-system entries) */}
      <Panel className="w-full p-5">
        <PanelHeader title="故事回顧" />
        <div className="flex flex-col gap-2 max-h-56 overflow-y-auto">
          {storyLog
            .filter((e) => e.entry_type !== "system")
            .slice(-10)
            .map((entry) => (
              <div key={entry.id} className="text-sm">
                {entry.entry_type === "action" && (
                  <p className="text-zinc-400">
                    <span className="text-gold">{entry.characters?.name ?? "Player"}:</span>{" "}
                    {entry.content}
                  </p>
                )}
                {entry.entry_type === "gm_response" && (
                  <GmText content={entry.content} />
                )}
              </div>
            ))}
        </div>
      </Panel>

      {/* Character growth — only available on good/normal endings */}
      {canGrow ? (
        <button
          onClick={onGrowth}
          className="w-full py-3 rounded-lg font-serif transition-all hover:brightness-110 flex items-center justify-center gap-2"
          style={{ background: "linear-gradient(180deg,#c9a96e,#a8884f)", color: "#0c0a07", boxShadow: "0 0 18px rgba(201,169,110,0.2)" }}
        >
          <TrendingUp size={16} strokeWidth={2} />角色成長 — 對本局成功使用過的技能進行成長檢定
        </button>
      ) : (
        <div className="w-full text-center text-zinc-600 text-sm py-2.5 rounded-lg" style={{ border: "1px solid #2e2416" }}>
          失敗結局不開放角色成長
        </div>
      )}

      {/* Action buttons */}
      <div className="flex gap-3 w-full">
        <button
          onClick={onScenarios}
          className="flex-1 py-3 rounded-lg font-medium transition-all hover:brightness-110"
          style={{ background: "rgba(26,21,14,0.9)", border: "1px solid rgba(201,169,110,0.35)", color: "#c9a96e" }}
        >
          瀏覽劇本
        </button>
        <button
          onClick={onHub}
          className="flex-1 py-3 rounded-lg font-medium transition-colors text-zinc-400 hover:text-zinc-200"
          style={{ background: "#1a150e", border: "1px solid #2e2416" }}
        >
          遊戲大廳
        </button>
        <button
          onClick={onDashboard}
          className="flex-1 py-3 rounded-lg font-medium transition-colors text-zinc-400 hover:text-zinc-200"
          style={{ background: "#1a150e", border: "1px solid #2e2416" }}
        >
          後台
        </button>
      </div>
    </div>
    </>
  );
}
