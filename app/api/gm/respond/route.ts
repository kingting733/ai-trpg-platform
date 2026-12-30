import { NextResponse } from "next/server";
import { generateGMResponseStreaming, sanitizeChoicesWithMeta, summarizeRejections, CHOICE_COUNT, GMAIInput, ScenarioGMContext, LedgerEntry, NpcEntry } from "@/lib/ai/gm";
import { ensureHorrorFx, horrorFxTag } from "@/lib/ai/text-fx";
import { buildSceneReactionDirective } from "@/lib/ai/scene-reaction";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadDraftScenarioForRoom } from "@/lib/server/room-scenario";
import {
  withDice, resolveAction, rollInjuryDamage, rollFirstAidHeal, resolveSanCheck,
  opensFire, resolveAttack, dodgeValueOf, dodgeFromDex, NPC_DEFAULT_DODGE, checkKindOf, AttackResult,
  parseAttackIntent, resolveActionTarget, spellTargetObject, type TargetIdentity, type TargetKey, type TargetResult,
  PLAYER_SKILL_LIST,
} from "@/lib/game/resolution";
import { generateSceneChoices } from "@/lib/ai/scene-choices";
import { untagQuestion } from "@/lib/game/talk";
import { clueWays, nameWords, namesObject } from "@/lib/game/clue-way";
import { turnDice } from "@/lib/server/turn-dice";
import { refreshStorySummary } from "@/lib/ai/summarize";
import { coerceEndings, evaluateEndings, endingWaitingAt, type ScenarioEnding } from "@/lib/game/endings";
import { generateEndingNarration } from "@/lib/ai/ending-narration";
import {
  decomposeObjectives,
  checkObjectiveProgress,
  incompleteObjectives,
  applyVerdict,
  appendPendingObjectiveTurn,
  coercePendingObjectiveTurns,
  buildJudgeFacts,
  Objective,
  ObjectiveProgress,
  PendingObjectiveTurn,
} from "@/lib/ai/objectives";
import { resolveScenarioObjectives } from "@/lib/game/objectives-def";
import {
  defaultVictoryIds, endingProgress, goalJudge, goalLost, goalReady, judgeableGoals, settleGoals, withGoalRules, withoutGoalRules, type GoalContext,
} from "@/lib/game/objective-rules";
import {
  coerceLocationGraph,
  type LocationGraph,
  type LocationState,
  prepareLocationTurn, classifyMovement, permitsEvidence,
  matchEvidence, enterLocation, refreshLocationProgress, locationLabel, type LocationNode,
  evaluateNpcPlacements, performedClues, needsForce, obtainableNow, acceptObtained, type EvidenceDef, unshownClueObjects, markCluesShown, describeMissedSights, startChases, arriveChasers,
  positionOf,
  composeSceneChoices,
  partitionExitsByNovelty,
  computeExits,
  eligibleCombatTargets,
  type SceneContext,
  type ClueContext,
  evaluateUnlocks,
  resolveNpcPresence,
  npcsPresentAt,
  isNpcDead,
  evalUnlockConditions,
  buildLocationBlock,
  stayedPutNote,
  type TravelDirective,
  type NpcEncounter,
} from "@/lib/game/locations";
import {
  npcComingsAndGoings, npcExitDirective, npcExitPermit, settleNpcExits, suspectedExits, type NpcExitInput, type NpcExitPermit,
} from "@/lib/game/npc-places";
import { type NpcRef, resolveNpc, npcStateKey, npcStateEntry, npcDisplayName } from "@/lib/game/npc";
import { mythosSpellByKey, resolveMythosCast, rollShrivellingDamage, detectMythosCastIntent, MYTHOS_MP_COST } from "@/lib/game/mythos";
import { npcAsAttacker, npcAttackType, coerceDisposition, coerceChase, isNpcHostile, fightsBack,
  resolveSocialAddressee, applyInfluenceImmunity, canCalm, corroboratesCalm, validateInjuryProposal,
  type InjuryPermit, type NpcRuntimeState } from "@/lib/game/npc-combat";
import {
  coerceInventory,
  applyItemEvents,
  addEvidenceItem,
  buildInventoryBlock,
  holdsFirearm,
  type InventoryItem,
} from "@/lib/game/inventory";

/** Player-facing wound state for an NPC. Its exact HP is GM-side state —
 *  players see how hurt it looks, never "剩餘 2/6" (playtest bug 12). */
function npcWound(hp: number, max: number): string {
  const r = max > 0 ? hp / max : 0;
  return r > 0.66 ? "輕傷" : r > 0.33 ? "負傷" : "重傷，搖搖欲墜";
}

const norm = (name: string) => name.normalize("NFKC").trim().toLowerCase();

let loggedMissingPendingObjectiveTurnsCol = false;

function logMissingPendingObjectiveTurnsColOnce(detail?: string): void {
  if (loggedMissingPendingObjectiveTurnsCol) return;
  loggedMissingPendingObjectiveTurnsCol = true;
  console.warn(
    `[objectives:pending] rooms.pending_objective_turns column is missing (run supabase/migrations/add_pending_objective_turns.sql manually) — treating as no pending turns.${detail ? ` (${detail})` : ""}`
  );
}

function isMissingPendingTurnsColumnError(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  if (e.code === "42703" || e.code === "PGRST204") return true;
  const m = (e.message ?? "").toLowerCase();
  return m.includes("pending_objective_turns") && (m.includes("does not exist") || m.includes("schema cache"));
}

let loggedMissingTurnLockCol = false;

function logMissingTurnLockColOnce(detail?: string): void {
  if (loggedMissingTurnLockCol) return;
  loggedMissingTurnLockCol = true;
  console.warn(
    `[turn:lock] rooms.turn_lock_until column is missing (run supabase/migrations/add_turn_lock.sql manually) — falling back to Version 2A behaviour.${detail ? ` (${detail})` : ""}`
  );
}

function isMissingTurnLockColumnError(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  if (e.code === "42703" || e.code === "PGRST204") return true;
  const m = (e.message ?? "").toLowerCase();
  return m.includes("turn_lock_until") && (m.includes("does not exist") || m.includes("schema cache"));
}

async function raceWithTimeout<T>(promise: Promise<T>, ms: number, fallback: T, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          console.warn(`[timeout] ${label} exceeded ${ms}ms — using fallback`);
          resolve(fallback);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function pickNextTurn(sortedChars: any[], fromIdx: number, curRound: number, fallbackUserId: string) {
  const isDown = (c: any) => c.hp <= 0 || c.san <= 0;
  let nextRound = curRound;
  let nextActor = sortedChars[0];
  for (let step = 1; step <= sortedChars.length; step++) {
    const idx = fromIdx + step;
    if (idx >= sortedChars.length && nextRound === curRound) nextRound = curRound + 1;
    const candidate = sortedChars[idx % sortedChars.length];
    if (!isDown(candidate) || step === sortedChars.length) {
      nextActor = candidate;
      break;
    }
  }
  return { nextActor, nextPlayerId: nextActor?.user_id ?? fallbackUserId, nextRound };
}

const SCENARIO_COLUMNS =
  "title, background, objective, rules, opening_scene, npcs, objectives, winning_targets, each_player_targets, failure_conditions, failure_turn_limit, ending_conditions, gm_notes, source_document, language, location_graph, endings";

export async function POST(request: Request) {
  let release: (() => Promise<boolean>) | undefined;
  try {
    return await respond(request, cleanup => { release = cleanup; });
  } catch (err) {
    console.error("[gm/respond] pre-stream resolution failed", err);
    const undone = release ? await release() : false;
    return NextResponse.json({ error: undone ? TURN_UNDONE : "回合結算失敗，請重新整理房間。" }, { status: 500 });
  }
}

/** What the player reads when a turn could not be told. */
const TURN_UNDONE = "主持人這次沒有回應。這次沒有扣回合，請再試一次。";
/** Everything about the room a turn may write before it is handed over. */
const TURN_COLUMNS = [
  "npc_states", "first_aid_log", "current_choices", "current_choices_for_player_id", "location_state", "inventory",
  "objectives", "objective_progress", "pending_objective_turns", "story_ledger", "story_summary",
] as const;

async function respond(request: Request, onLease: (cleanup: () => Promise<boolean>) => void) {
  const supabase = createClient();
  // Authoritative in-room state (character HP/SAN) is written server-side from
  // resolved dice results. After hardening, `characters` has no client UPDATE
  // policy, so those writes go through the service-role client. All values are
  // computed here from server-owned rolls; the client never supplies them.
  const admin = createAdminClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "請先登入。" }, { status: 401 });

  const body = await request.json() as {
    roomId: string;
    actionText: string;
    forcedSkill?: string | null;
    moveToNodeId?: unknown;
    expectedRound?: number;
  };
  const { roomId, forcedSkill, moveToNodeId } = body;
  let actionText = body.actionText;
  const refuse = (error: string, status = 400) => NextResponse.json({ error }, { status });

  // Verify caller is a room participant and it's actually their turn
  const { data: room } = await supabase
    .from("rooms")
    .select(`*, scenarios(${SCENARIO_COLUMNS})`)
    .eq("id", roomId)
    .single();
  if (!room) return NextResponse.json({ error: "找不到房間。" }, { status: 404 });
  if (room.status !== "in_progress") {
    return NextResponse.json({ error: "本場冒險尚未開始或已結束。" }, { status: 409 });
  }
  if (room.current_turn_player_id !== user.id) {
    return refuse("尚未輪到你行動。", 403);
  }
  if (body.expectedRound !== undefined && body.expectedRound !== room.current_round) {
    return refuse("回合已更新，請重新選擇行動。", 409);
  }
  // A draft room's scenario is hidden from everyone but its creator by RLS.
  if (!(room as any).scenarios) (room as any).scenarios = await loadDraftScenarioForRoom(room, SCENARIO_COLUMNS);

  // Fetch the real party from the database — characters + their player usernames
  const { data: characters } = await supabase
    .from("characters")
    .select("*, users(username)")
    .eq("room_id", roomId);

  if (!characters || characters.length === 0) {
    return NextResponse.json(
      { error: "房間內沒有可行動的調查員。" },
      { status: 400 }
    );
  }

  const sortedByDex = [...characters].sort((a, b) => b.dex - a.dex);
  const currentIndex = sortedByDex.findIndex((c) => c.user_id === user.id);

  // resolvedActor = the character who just submitted the action (narration is about them).
  // Always derived strictly from the authenticated user.id — never trust client-supplied ids.
  const resolvedActor = sortedByDex.find((c) => c.user_id === user.id) ?? null;
  if (!resolvedActor) {
    return NextResponse.json({ error: "找不到你在本房間的調查員。" }, { status: 403 });
  }
  if (resolvedActor.hp <= 0 || resolvedActor.san <= 0) {
    return NextResponse.json({ error: "你的調查員已倒下或精神崩潰，無法行動。" }, { status: 409 });
  }

  // === DICE RESOLUTION ===
  // The SYSTEM decides the outcome; the GM only narrates it.
  //
  // CONTESTED ATTACK takes priority: when the action is an attack (STR/搏鬥 verb)
  // aimed at an identifiable combatant (player OR npc), the attacker rolls to hit,
  // the defender rolls 閃避, and the server rolls & applies damage to the TARGET.
  // Otherwise we fall back to the normal solo action check (which resolves the
  // ACTOR's own STR/搏鬥/skill roll and any self-consequences + SAN check).

  // NPC roster known to the room (declared in the scenario + any already damaged).
  // `id` is the stable reference used by placements/encounters/endings; legacy
  // rosters without ids resolve by name (see lib/game/npc). The runtime never
  // mints ids — it only consumes persisted ones.
  const scenarioNpcs: Array<{ id?: string; name: string; hp?: number }> = Array.isArray((room as any).scenarios?.npcs)
    ? (room as any).scenarios.npcs.filter((n: any) => n && typeof n === "object" && typeof n.name === "string")
    : [];
  const npcRoster: NpcRef[] = scenarioNpcs.map((n) => ({ id: n.id, name: n.name }));
  let npcStateNow: Record<string, NpcRuntimeState> =
    (room.npc_states && typeof room.npc_states === "object") ? room.npc_states : {};

  let roll = null as ReturnType<typeof resolveAction> | null;
  let attack: AttackResult | null = null;
  let attackSelfDmg = 0;
  // Who the actor attacked this turn (weapon or damaging spell) — feeds the
  // SCENE REACTION directive, so the victim and the witnesses respond.
  let violence: { victim: string; victimIsNpc: boolean; hurt: boolean } | null = null;
  // Everyone whose HP the server already settled by combat this turn (attack,
  // spell, NPC strike — hit or miss). A GM-flagged injury on one of them is a
  // second charge for the same blow (playtest: 打陳婆婆 −5 by the NPC strike,
  // then −2 more from the GM's narration of it), so it is dropped.
  const combatSettled = new Set<TargetKey>();
  let authorizedCalm: TargetKey | null = null;
  let injuryPermit: InjuryPermit | null = null; // No authored hazard issues a permit in this batch.
  let actorDied = false;
  let actorBroke = false;

  // Pieces produced by an attack that must be written AFTER the action log row.
  let attackSystemLog: string | null = null;
  const attackLedgerEntries: LedgerEntry[] = [];

  const objProgress: ObjectiveProgress = room.objective_progress ?? {};
  const locationGraph = coerceLocationGraph(room.scenarios?.location_graph);
  const prepared = locationGraph ? prepareLocationTurn(locationGraph, room.location_state, sortedByDex, room.current_round, objProgress) : null;
  const locState = prepared?.state ?? null;
  const origin = locationGraph && locState ? positionOf(locState, resolvedActor.id, locationGraph) : null;
  let actorNode = origin;
  // A pursuer whose round has come is here BEFORE anything is aimed or moved:
  // leaving this turn still gets away from it, staying does not, and it can be
  // struck. Only a copy so far — a refused action saves none of this.
  const caughtUp = locationGraph && locState
    ? arriveChasers(locationGraph, locState, room.current_round, objProgress, npcRoster, (key) => isNpcDead(key, npcRoster, npcStateNow))
    : [];
  const classified = classifyMovement(typeof actionText === "string" ? actionText : "", locationGraph, locState, origin,
    forcedSkill, moveToNodeId, sortedByDex.filter(c => c.id !== resolvedActor.id));
  /** Clue rules as of now, at a node: what is locked away, and who is there. */
  const clueCtxAt = (node: string | null | undefined): ClueContext => ({
    round: room.current_round, progress: objProgress, roster: npcRoster,
    npcsHere: locationGraph && locState
      ? npcsPresentAt(locationGraph, locState, room.current_round, objProgress, node, npcRoster, npcStateNow) : [],
    party: sortedByDex.filter((c) => c.id !== resolvedActor.id).map((c) => c.name),
  });
  // Clue ids this action obtains outright. Doing exactly what a clue's 取得方式
  // asks for needs no dice: the player saw the thing and picked it up. A
  // non-search check — picking a lock, talking somebody round — still has to be
  // passed. Handling a clue that is right HERE is never travel, even when its
  // wording resembles another place (「查看員工通道門上的告示」 → 員工休息室).
  const cluesPerformed: string[] =
    locationGraph && locState && moveToNodeId === undefined && typeof actionText === "string" &&
    classified.kind !== "walk" && classified.kind !== "leaveMap" && checkKindOf(actionText, forcedSkill) !== "other"
      ? performedClues(actionText, locationGraph, locState, origin, clueCtxAt(origin)).map((e) => e.id)
      : [];
  const movement: typeof classified = cluesPerformed.length ? { kind: "local", search: true } : classified;
  const label = (node: LocationNode) => locationLabel(node, locationGraph!, locState!, actorNode);
  if (moveToNodeId !== undefined) {
    if (forcedSkill != null || movement.kind !== "walk") {
      console.info(`[move:refuse] room=${roomId} actor=${resolvedActor.name} node=${origin ?? "-"} moveToNodeId=${String(moveToNodeId)} skill=${forcedSkill ?? "-"}`);
      return refuse("目前無法前往該地點，請重新選擇。");
    }
    actionText = `前往${label(movement.node)}`;
  }
  if (movement.kind === "unresolvedTravel") {
    console.info(`[move:refuse] room=${roomId} actor=${resolvedActor.name} node=${origin ?? "-"} unresolved=${JSON.stringify(typeof actionText === "string" ? actionText.slice(0, 60) : "")}`);
    return refuse("無法確認要前往的地點，請指明地點名稱或使用「移動」按鈕。");
  }
  if (typeof actionText !== "string" || !actionText.trim()) return refuse("請輸入行動。");
  const selectedSpell = forcedSkill ? mythosSpellByKey(forcedSkill) : null;
  if (forcedSkill != null && !selectedSpell && !PLAYER_SKILL_LIST.some(s => s.key === forcedSkill))
    return refuse("無法使用此技能，請重新選擇。");
  const pureWalk = movement.kind === "walk" && movement.pure;

  // Only the latest turn per actor has a known location. Even a failed
  // narration can follow a move, so it supersedes that actor's older turns.
  const sceneLimit = 20;
  const sceneQuery = supabase
    .from("story_logs")
    .select("entry_type, content, character_id")
    .eq("room_id", roomId);
  const sceneTypes = ["action", "gm_response"];
  const filtered = sceneQuery.in?.("entry_type", sceneTypes);
  const { data: recentSceneLogs } = await (filtered ?? sceneQuery)
    .order("created_at", { ascending: false })
    .limit(sceneLimit);
  const rows = (recentSceneLogs ?? []).filter(row => sceneTypes.includes(row.entry_type));
  const fallbackNotice = /^(?:（系統提示：|\[System notice:|\[GM response could not be parsed|\[AI GM is not configured)/;
  const seenActors = new Set<string>();
  let sceneContext = "";
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.entry_type === "action") {
      if (row.character_id) seenActors.add(row.character_id);
      continue;
    }
    const text = row.content;
    if (typeof text !== "string" || fallbackNotice.test(text)) continue;
    if (locationGraph && locState && origin) {
      const prev = rows[i + 1];
      if (!prev) {
        // A full window may have cut off the action before this reply.
        if (recentSceneLogs?.length === sceneLimit || origin !== locationGraph.nodes.find(n => n.initial === "unlocked")?.id) break;
      } else {
        const prevActorId = prev.character_id;
        if (prev.entry_type !== "action" || !prevActorId || seenActors.has(prevActorId)) continue;
        if (sortedByDex.length > 1 && !prepared?.savedPositions[prevActorId]) continue;
        const position = sortedByDex.length > 1
          ? locState.positions[prevActorId]
          : positionOf(locState, prevActorId, locationGraph);
        if (position !== origin) continue;
      }
    }
    sceneContext = text;
    break;
  }

  const mythosSpell = selectedSpell ?? (!forcedSkill && movement.kind === "local"
    ? mythosSpellByKey(detectMythosCastIntent(actionText, resolvedActor.mythos_skills)) : null);
  const hasPlacementFor = (key: string): boolean =>
    !!locationGraph?.npc_placements.some((p) => npcStateKey(p.npc, npcRoster) === key);
  function withNpcAnchor(key: string, entry: NpcRuntimeState, node: string | null = actorNode): NpcRuntimeState {
    if (!locationGraph || !locState || !node || locState.status[node] !== "unlocked" || hasPlacementFor(key)) return entry;
    return entry.at_node === node ? entry : { ...entry, at_node: node };
  }
  function putNpcState(states: Record<string, NpcRuntimeState>, key: string, entry: NpcRuntimeState) {
    const decl = resolveNpc(key, npcRoster);
    if (decl?.id && decl.id === key && decl.name !== key) delete states[decl.name];
    states[key] = entry;
  }
  function presentHere() {
    return new Set(locationGraph && locState
      ? npcsPresentAt(locationGraph, locState, room.current_round, objProgress, actorNode, npcRoster, npcStateNow) : []);
  }
  const combatPlacedKeys = presentHere();
  function sceneIdentities(includeSelf = false): TargetIdentity[] {
    const pcs: TargetIdentity[] = sortedByDex.map(c => ({
      key: `PC:${c.id}`, name: c.name,
      eligible: (includeSelf || c.id !== resolvedActor.id) && c.hp > 0 && c.san > 0 &&
        (!locationGraph || !locState || positionOf(locState, c.id, locationGraph) === actorNode),
    }));
    const keys = new Set([...npcRoster.map(n => n.id ?? n.name), ...Object.keys(npcStateNow).map(ref => npcStateKey(ref, npcRoster))]);
    for (const key of Array.from(keys)) {
      const decl = resolveNpc(key, scenarioNpcs) as NpcEntry | undefined;
      const st = npcStateEntry(key, npcRoster, npcStateNow);
      const alive = st?.alive !== false && (st?.hp ?? decl?.hp ?? 1) > 0;
      const presence = locationGraph && locState
        ? resolveNpcPresence(locationGraph, locState, room.current_round, objProgress, key, npcRoster, npcStateNow)
        : null;
      const reachable = !presence || presence.kind === "unanchored" || (presence.kind === "at" && presence.node === actorNode);
      const display = decl?.name ?? key;
      pcs.push({ key: `NPC:${key}`, name: display, aliases: display !== key ? [key] : undefined,
        eligible: alive && reachable,
        hostile: isNpcHostile(st, coerceDisposition(decl?.disposition)), social_immune: decl?.social_immune });
    }
    return pcs;
  }
  function anchoredElsewhereRefusal(res: TargetResult, actionZh: string): string | null {
    if (!locationGraph || !locState || res.kind !== "decline" || !res.target?.key.startsWith("NPC:")) return null;
    const key = res.target.key.slice(4);
    // Never confirm somebody the story has not mentioned yet.
    if (!rows.some((r) => r.entry_type === "gm_response" && typeof r.content === "string" && r.content.includes(res.target!.name))) return null;
    const st = npcStateEntry(key, npcRoster, npcStateNow);
    const alive = st?.alive !== false && (st?.hp ?? resolveNpc(key, scenarioNpcs)?.hp ?? 1) > 0;
    if (!alive) return null;
    const presence = resolveNpcPresence(locationGraph, locState, room.current_round, objProgress, key, npcRoster, npcStateNow);
    return presence.kind === "offstage" || (presence.kind === "at" && presence.node !== actorNode)
      ? `「${res.target.name}」不在這裡，無法${actionZh}。`
      : null;
  }
  const known = sceneIdentities();
  const social = resolveSocialAddressee(actionText, known);
  const addressed = social.result.kind === "exact" || social.result.kind === "uniqueHostileFallback" ? social.result.target : null;
  let immuneName: string | null = null;
  // === NO GUN, NO SHOT === Refused before anything is rolled or written, so
  // the turn is not spent. The gun has to be in the party's bag first.
  const armed = holdsFirearm(coerceInventory((room as any).inventory));
  if (!armed && !mythosSpell && (forcedSkill === "firearms" || opensFire(actionText))) {
    console.info(`[attack:no-gun] room=${roomId} actor=${resolvedActor.name} action=${JSON.stringify(actionText.slice(0, 60))}`);
    return refuse("你手上沒有能開火的武器。先在故事裡找到並拿到它，或改用別的方式。（這次不會用掉你的回合）");
  }
  const wordedAttack = !mythosSpell && movement.kind === "local"
    ? parseAttackIntent(actionText, known.map(t => t.name), forcedSkill) : null;
  // Shooting words that are not the actor firing (「把他轟出去」「阻止他開槍」):
  // with no gun in the party they can never be a shot.
  const attackIntent = wordedAttack?.type === "ranged" && !armed ? null : wordedAttack;
  const attackTarget = attackIntent ? resolveActionTarget(attackIntent, known) : null;
  if (attackTarget?.kind === "ambiguous" || attackTarget?.kind === "decline") {
    console.info(`[target:refuse] room=${roomId} kind=attack result=${attackTarget.kind} named=${attackTarget.kind === "decline" ? (attackTarget.target?.key ?? "-") : "-"} actor=${resolvedActor.name} node=${actorNode ?? "-"}`);
    return refuse(anchoredElsewhereRefusal(attackTarget, "攻擊") ?? "無法確認攻擊對象，請指明在場的目標。");
  }
  const target = attackTarget?.kind === "exact" || attackTarget?.kind === "uniqueHostileFallback" ? attackTarget.target : null;
  const attackType = attackIntent?.type;
  const targetChar = target?.key.startsWith("PC:") ? sortedByDex.find(c => c.id === target.key.slice(3)) : null;
  const targetNpcKey = target?.key.startsWith("NPC:") ? target.key.slice(4) : null;
  const targetNpcName = targetNpcKey ? target!.name : null;
  let mythosKey: string | null = null;
  let mythosCast: Extract<ReturnType<typeof resolveMythosCast>, { ok: true }> | null = null;
  let mythosTargetName: string | null = null;
  let mythosDirective: string | null = null;
  if (mythosSpell && resolvedActor) {
    const knownSpells: string[] = Array.isArray(resolvedActor.mythos_skills) ? resolvedActor.mythos_skills : [];
    if (!knownSpells.includes(mythosSpell.key)) {
      return NextResponse.json({ error: `${resolvedActor.name} 未曾銘刻「${mythosSpell.zh}」。` }, { status: 400 });
    }
    if (mythosSpell.needsTarget) {
      const eligible = known.map(t => ({ ...t, eligible: t.eligible && t.key.startsWith("NPC:") &&
        (mythosSpell.effect !== "calm" || !!t.hostile) }));
      const result = resolveActionTarget(spellTargetObject(actionText, mythosSpell.zh), eligible, "spell");
      if (result.kind !== "exact" && result.kind !== "uniqueHostileFallback") {
        console.info(`[target:refuse] room=${roomId} kind=spell spell=${mythosSpell.key} result=${result.kind} named=${result.kind === "decline" ? (result.target?.key ?? "-") : "-"} actor=${resolvedActor.name} node=${actorNode ?? "-"}`);
        return refuse(anchoredElsewhereRefusal(result, `施展「${mythosSpell.zh}」`) ?? `「${mythosSpell.zh}」需要指明一個可施術的在場目標。`);
      }
      mythosTargetName = result.target.name;
      mythosKey = result.target.key.slice(4);
    }
    if ((resolvedActor.mp ?? 0) < MYTHOS_MP_COST) {
      return NextResponse.json({ error: `魔力不足——施展「${mythosSpell.zh}」需要 ${MYTHOS_MP_COST} 點魔力。` }, { status: 400 });
    }
  }

  // === ATOMIC TURN LEASE LOCK (Finding 2, Version 2B) ===
  // Acquired after all 400 validation refusals (e.g. Mythos cast errors) and
  // before any dice/HP/story_logs mutations. Self-expires in 75s (just above
  // Vercel's 60s maxDuration) so a hard-killed lambda cannot brick the room.
  // If rooms.turn_lock_until has not been migrated yet, logs once and falls
  // back to Version 2A behaviour.
  let turnLockAcquired = false;
  const leaseIso = new Date(Date.now() + 75_000).toISOString();
  if (!Object.prototype.hasOwnProperty.call(room, "turn_lock_until")) {
    logMissingTurnLockColOnce();
  } else {
    const nowIso = new Date().toISOString();
    const { data: lockRow, error: lockErr } = await admin
      .from("rooms")
      .update({ turn_lock_until: leaseIso })
      .eq("id", roomId)
      .eq("status", "in_progress")
      .eq("current_turn_player_id", user.id)
      .eq("current_round", room.current_round)
      .or(`turn_lock_until.is.null,turn_lock_until.lt.${nowIso}`)
      .select("id")
      .maybeSingle();
    if (lockErr) {
      if (isMissingTurnLockColumnError(lockErr)) {
        logMissingTurnLockColOnce(lockErr.message);
      } else {
        console.error(`[turn:lock] failed to acquire turn lock for room=${roomId}:`, lockErr);
        return NextResponse.json({ error: "上一回合仍在結算中，請稍候。" }, { status: 409 });
      }
    } else if (!lockRow) {
      return NextResponse.json({ error: "上一回合仍在結算中，請稍候。" }, { status: 409 });
    } else {
      turnLockAcquired = true;
    }
  }

  async function releaseLease() {
    if (!turnLockAcquired) return;
    try {
      const { error } = await admin.from("rooms").update({ turn_lock_until: null }).eq("id", roomId)
        .eq("turn_lock_until", leaseIso).eq("current_turn_player_id", user!.id).eq("current_round", room!.current_round);
      if (error) console.error("[turn:lock] release failed", error);
      else turnLockAcquired = false;
    } catch (err) {
      console.error("[turn:lock] unexpected error releasing lease", err);
    }
  }

  // === UNDO === A turn is settled step by step (HP, map, bag, log) before the
  // GM narrates it. If the narration then fails, the player has paid for a turn
  // they never got to read. So remember how everything stood, and put it back.
  const { data: roomBefore, error: roomBeforeErr } = await admin.from("rooms").select("*").eq("id", roomId).single();
  const { data: partyBefore, error: partyBeforeErr } = await admin.from("characters").select("id, hp, san, mp").eq("room_id", roomId);
  if (roomBeforeErr || partyBeforeErr || !roomBefore || !partyBefore) {
    console.error(`[turn:undo] could not read the state before the turn, room=${roomId}:`, roomBeforeErr ?? partyBeforeErr);
    await releaseLease();
    return refuse("連線不穩，請再試一次。", 503);
  }
  // Read before the lease, so another request may have been mid-turn (or been
  // undone) in between: never settle a turn on numbers that no longer hold.
  const vitals = (list: any[]) => list.map((c) => `${c.id}:${c.hp}:${c.san}:${c.mp}`).sort().join();
  if (vitals(partyBefore) !== vitals(characters) ||
    JSON.stringify([roomBefore.location_state, roomBefore.npc_states, roomBefore.inventory]) !== JSON.stringify([room.location_state, room.npc_states, room.inventory])) {
    await releaseLease();
    return refuse("上一回合剛結算完，請再送出一次。", 409);
  }
  let handedOver = false;
  let turnStartedAt: string | null = null;
  /** Put the room back as it was before this turn. False when it could not be. */
  async function undoTurn(): Promise<boolean> {
    if (handedOver) return false;
    try {
      for (const c of partyBefore!)
        await admin.from("characters").update({ hp: c.hp, san: c.san, mp: c.mp }).eq("id", c.id).throwOnError();
      if (turnStartedAt) await admin.from("story_logs").delete().eq("room_id", roomId).gte("created_at", turnStartedAt)
        .in("entry_type", ["action", "system", "location_media", "gm_response"]).throwOnError();
      const back = Object.fromEntries(TURN_COLUMNS.filter((k) => k in roomBefore).map((k) => [k, roomBefore[k]]));
      await admin.from("rooms").update(back).eq("id", roomId)
        .eq("current_turn_player_id", user!.id).eq("current_round", room!.current_round).throwOnError();
      await releaseLease();
      console.warn(`[turn:undo] room=${roomId} round=${room!.current_round} actor=${resolvedActor.name}: narration failed, turn undone`);
      return true;
    } catch (err) {
      console.error(`[turn:undo] FAILED room=${roomId} round=${room!.current_round}; the turn stays half settled:`, err);
      await releaseLease();
      return false;
    }
  }

  onLease(undoTurn);
  const dice = turnDice(roomId, room.current_round, user.id);
  if (mythosSpell) {
    const cast = resolveMythosCast(mythosSpell, resolvedActor, dice);
    if (!cast.ok) {
      await releaseLease();
      return refuse("魔力不足，無法施術。");
    }
    mythosCast = cast;
  }

  if (attackType && resolvedActor && (targetChar || targetNpcName)) {
    // ── Contested attack path ──
    const isNpc = !targetChar;
    const targetName: string = isNpc ? (targetNpcName as string) : targetChar.name;
    // Defender 閃避: players use DEX/3 (or stored skill). For an NPC, use the
    // declared sheet's DEX/3 when it has one, so a nimble NPC actually evades
    // better than a sluggish one; fall back to the flat default for stat-less,
    // GM-invented NPCs.
    let dodgeVal: number;
    if (!isNpc) {
      dodgeVal = dodgeValueOf(targetChar);
    } else {
      const declaredNpc = resolveNpc(targetNpcKey!, scenarioNpcs as any);
      const npcDex = declaredNpc && typeof (declaredNpc as any).dex === "number" ? (declaredNpc as any).dex : null;
      dodgeVal = npcDex != null && npcDex > 0 ? dodgeFromDex(npcDex) : NPC_DEFAULT_DODGE;
    }
    attack = withDice(dice, () => resolveAttack(resolvedActor, dodgeVal, attackType, targetName, isNpc));
    violence = { victim: targetName, victimIsNpc: isNpc, hurt: attack.damage > 0 };
    combatSettled.add(target!.key);
    if (attack.fumble) combatSettled.add(`PC:${resolvedActor.id}`);

    if (attack.damage > 0) {
      if (isNpc) {
        const npcStates = { ...npcStateNow };
        const stateKey = targetNpcKey!;
        let npc = npcStateEntry(stateKey, npcRoster, npcStates);
        if (!npc) {
          const declared = resolveNpc(stateKey, scenarioNpcs);
          const maxHp = declared && typeof declared.hp === "number"
            ? declared.hp : 10;
          npc = { hp: maxHp, max_hp: maxHp, alive: true };
        }
        npc = { ...npc, hp: Math.max(0, npc.hp - attack.damage) };
        if (npc.hp <= 0) npc.alive = false;
        putNpcState(npcStates, stateKey, npc);
        await admin.from("rooms").update({ npc_states: npcStates }).eq("id", roomId).throwOnError();
        npcStateNow = npcStates; // keep in-memory state current for endings eval
        attack.target_hp_after = npc.hp;
        attack.target_died = !npc.alive;
        attackSystemLog = npc.alive
          ? `💢 ${targetName} 被 ${resolvedActor.name} 的${attack.skill_label}攻擊命中（−${attack.damage} HP，${npcWound(npc.hp, npc.max_hp)}）`
          : `☠ ${targetName} 被 ${resolvedActor.name} 擊倒，已死亡。`;
        attackLedgerEntries.push({
          turn: room.current_round, type: npc.alive ? "event" : "death", character: targetName,
          fact: npc.alive
            ? `被 ${resolvedActor.name} 攻擊（${attack.skill_label}，−${attack.damage} HP）`
            : `被 ${resolvedActor.name} 擊殺`,
        });
      } else {
        const newHp = Math.max(0, targetChar.hp - attack.damage);
        await admin.from("characters").update({ hp: newHp }).eq("id", targetChar.id).throwOnError();
        targetChar.hp = newHp; // keep roster in sync for turn-advance & all-dead checks
        attack.target_hp_after = newHp;
        attack.target_died = newHp <= 0;
        attackSystemLog = newHp > 0
          ? `💢 ${targetName} 被 ${resolvedActor.name} 的${attack.skill_label}攻擊命中（−${attack.damage} HP，剩餘 ${newHp}）`
          : `☠ ${targetName} 被 ${resolvedActor.name} 擊倒。`;
        attackLedgerEntries.push({
          turn: room.current_round, type: newHp <= 0 ? "death" : "event", character: targetName,
          fact: newHp <= 0
            ? `被 ${resolvedActor.name} 擊倒陣亡`
            : `被 ${resolvedActor.name} 攻擊（${attack.skill_label}，−${attack.damage} HP）`,
        });
      }
    } else if (attack.fumble && resolvedActor) {
      // 大失敗 (critical failure): the attacker botches and hurts THEMSELVES —
      // stumbles into their own strike, recoil, a slip. 1d2 self-damage.
      const selfDmg = withDice(dice, () => rollInjuryDamage("minor")).amount; // 1d2
      const attackerRow = sortedByDex.find((c: any) => c.id === resolvedActor.id);
      const curHp = attackerRow ? attackerRow.hp : null;
      if (attackerRow && curHp != null && curHp > 0) {
        attackSelfDmg = selfDmg;
        const newHp = Math.max(0, curHp - selfDmg);
        await admin.from("characters").update({ hp: newHp }).eq("id", attackerRow.id).throwOnError();
        attackerRow.hp = newHp; // keep roster in sync for turn-advance & all-dead checks
        if (newHp <= 0) actorDied = true;
        attackSystemLog = newHp > 0
          ? `💥 ${resolvedActor.name} 攻擊大失敗，反傷自己（−${selfDmg} HP，剩餘 ${newHp}）。`
          : `☠ ${resolvedActor.name} 攻擊大失敗，反傷倒下。`;
        attackLedgerEntries.push({
          turn: room.current_round, type: newHp <= 0 ? "death" : "event", character: resolvedActor.name,
          fact: newHp <= 0 ? `攻擊大失敗反傷倒下` : `攻擊大失敗，反傷自己（−${selfDmg} HP）`,
        });
      } else {
        attackSystemLog = `💥 ${resolvedActor.name} 攻擊大失敗。`;
      }
    } else {
      // Missed or dodged — no damage.
      attackSystemLog = attack.dodged
        ? `🌀 ${attack.target_name} 閃避了 ${resolvedActor.name} 的攻擊。`
        : `✖ ${resolvedActor.name} 的攻擊落空。`;
    }

    // RETALIATION — attacking an NPC (hit or miss) turns it hostile, so it
    // fights back via the NPC-aggression pass below. A friendly NPC never
    // does (「友善（從不攻擊）」) — the SCENE REACTION directive has the GM
    // show it cowering or pleading instead.
    if (isNpc && fightsBack(coerceDisposition((resolveNpc(targetNpcKey!, scenarioNpcs) as any)?.disposition))) {
      const states = { ...npcStateNow };
      const key = targetNpcKey!;
      const existing = states[key] ?? npcStateEntry(key, npcRoster, states);
      if (!existing || existing.alive !== false) {
        const declared = resolveNpc(targetNpcKey!, scenarioNpcs);
        const maxHp = declared && typeof declared.hp === "number" ? declared.hp : 10;
        const next: NpcRuntimeState = existing
          ? { ...existing, stance: "hostile" }
          : { hp: maxHp, max_hp: maxHp, alive: true, stance: "hostile" };
        putNpcState(states, key, withNpcAnchor(key, next));
        npcStateNow = states;
        await admin.from("rooms").update({ npc_states: npcStateNow }).eq("id", roomId).throwOnError();
      }
    }

    // The horror SAN check stacks on top of the attack, exactly like every
    // other action — charging the monster must not be a way to DODGE the
    // scene's SAN roll.
    const attackSanCheck = withDice(dice, () => resolveSanCheck(sceneContext, resolvedActor)); // the scene, not the player's words
    if (attackSanCheck && attackSanCheck.san_loss > 0) {
      const newSan = Math.max(0, resolvedActor.san - attackSanCheck.san_loss);
      actorBroke = newSan <= 0;
      await admin.from("characters").update({ san: newSan }).eq("id", resolvedActor.id).throwOnError();
      resolvedActor.san = newSan;
    }

    // Build a RollResult so the existing dice UI shows the attacker's to-hit roll,
    // with the dodge + damage detail attached under `attack`.
    const hitLabel = attack.fumble
      ? (attackSelfDmg > 0 ? `攻擊大失敗，反傷自己（−${attackSelfDmg} HP）` : "攻擊大失敗")
      : !attack.hit
      ? "攻擊失手"
      : attack.crit
      ? `重擊命中 ${attack.target_name}（無法閃避），造成 ${attack.damage} 點傷害`
      : attack.dodged
      ? `命中判定成功，但被 ${attack.target_name} 閃避`
      : `命中 ${attack.target_name}，造成 ${attack.damage} 點傷害`;
    roll = {
      requires_check: true,
      stat_used: attack.skill_label,
      target: attack.attack_target,
      d100_roll: attack.attack_roll,
      outcome: attack.attack_outcome,
      hp_change: 0,
      san_change: 0, // attack itself costs no SAN; the horror check is separate
      consequence_summary: hitLabel,
      san_check: attackSanCheck, // rendered as its own dice box, as usual
      attack,
    };
  } else if (mythosCast && mythosSpell && resolvedActor) {
    // ── Mythos cast — costs already rolled; apply them, then the effect ──
    // The horror SAN check stacks on top of the cast price, exactly like every
    // other action (casting must not be a way to DODGE the scene's SAN roll).
    const mythosSanCheck = withDice(dice, () => resolveSanCheck(sceneContext, resolvedActor)); // the scene, not the player's words
    const horrorLoss = mythosSanCheck?.san_loss ?? 0;
    const totalSanLoss = Math.min(resolvedActor.san, mythosCast.sanLoss + horrorLoss);
    const newMp = Math.max(0, (resolvedActor.mp ?? 0) - mythosCast.mpCost);
    const newSan = Math.max(0, resolvedActor.san - totalSanLoss);
    actorBroke = newSan <= 0;
    await admin.from("characters").update({ mp: newMp, san: newSan }).eq("id", resolvedActor.id).throwOnError();
    resolvedActor.mp = newMp;
    resolvedActor.san = newSan;

    const succeeded = mythosCast.outcome === "success" || mythosCast.outcome === "critical_success";
    const costNote = `理智 −${mythosCast.sanLoss}，魔力 −${mythosCast.mpCost}`;

    if (mythosSpell.effect === "damage" && mythosKey) combatSettled.add(`NPC:${mythosKey}`);
    if (succeeded && mythosSpell.effect === "damage" && mythosTargetName) {
      // Shrivelling damage — same NPC-hp authority path as attacks, no dodge.
      const damage = rollShrivellingDamage(mythosCast.outcome, dice);
      const npcStates = { ...npcStateNow };
      const stateKey = mythosKey!;
      let npc = npcStateEntry(stateKey, npcRoster, npcStates);
      if (!npc) {
        const declared = resolveNpc(stateKey, scenarioNpcs);
        const maxHp = declared && typeof declared.hp === "number" ? declared.hp : 10;
        npc = { hp: maxHp, max_hp: maxHp, alive: true };
      }
      npc = { ...npc, hp: Math.max(0, npc.hp - damage) };
      if (npc.hp <= 0) npc.alive = false;
      // Surviving victims of forbidden magic turn hostile (same as being
      // attacked) — unless friendly, who never fight back.
      if (npc.alive && fightsBack(coerceDisposition((resolveNpc(stateKey, scenarioNpcs) as any)?.disposition))) {
        npc = withNpcAnchor(stateKey, { ...npc, stance: "hostile" });
      }
      putNpcState(npcStates, stateKey, npc);
      await admin.from("rooms").update({ npc_states: npcStates }).eq("id", roomId).throwOnError();
      npcStateNow = npcStates;
      violence = { victim: mythosTargetName, victimIsNpc: true, hurt: true };

      attackSystemLog = npc.alive
        ? `🜏 ${mythosTargetName} 被 ${resolvedActor.name} 的「${mythosSpell.zh}」灼傷（−${damage} HP，${npcWound(npc.hp, npc.max_hp)}）`
        : `☠ ${mythosTargetName} 在「${mythosSpell.zh}」下凋萎而亡。`;
      attackLedgerEntries.push({
        turn: room.current_round, type: npc.alive ? "event" : "death", character: mythosTargetName,
        fact: npc.alive
          ? `被 ${resolvedActor.name} 的禁咒「${mythosSpell.zh}」灼傷（−${damage} HP）`
          : `被 ${resolvedActor.name} 的禁咒「${mythosSpell.zh}」殺死`,
      });
      mythosDirective = `MYTHOS SPELL (authoritative): ${resolvedActor.name} 成功施展禁咒「${mythosSpell.zh}」，${mythosTargetName} 受到 ${damage} 點傷害${npc.alive ? "" : "並已死亡"}. Narrate unnatural, withering harm — flesh desiccating, warmth draining. The mechanical outcome above is final.`;
    } else if (succeeded && mythosSpell.effect === "calm" && mythosTargetName) {
      // Elder Sign — repels even the social_immune; stance → neutral, clear at_node.
      const key = mythosKey!;
      const maxHp = resolveNpc(key, scenarioNpcs)?.hp ?? 10;
      const cur = npcStateEntry(key, npcRoster, npcStateNow) ?? { hp: maxHp, max_hp: maxHp, alive: true };
      authorizedCalm = `NPC:${key}`;
      const { at_node: _drop, ...rest } = cur;
      const states = { ...npcStateNow };
      putNpcState(states, key, { ...rest, stance: "neutral" });
      npcStateNow = states;
      await admin.from("rooms").update({ npc_states: npcStateNow }).eq("id", roomId).throwOnError();
      attackSystemLog = `🜏 ${resolvedActor.name} 舉起「${mythosSpell.zh}」，${mythosTargetName} 退避了，不再敵對。`;
      attackLedgerEntries.push({
        turn: room.current_round, type: "event", character: mythosTargetName,
        fact: `被 ${resolvedActor.name} 的「${mythosSpell.zh}」逼退，不再敵對`,
      });
      mythosDirective = `MYTHOS SPELL (authoritative): ${resolvedActor.name} 成功以「${mythosSpell.zh}」逼退 ${mythosTargetName} — it recoils from the sign and ceases hostility. Narrate its unwilling, unnatural retreat.`;
    } else if (succeeded && mythosSpell.effect === "reveal") {
      mythosDirective = `MYTHOS REVEAL (authoritative): ${resolvedActor.name} 成功施展「${mythosSpell.zh}」— the dead answer. Reveal exactly ONE true, GM-internal piece of information relevant to the CURRENT scene (a hidden truth of this place, an entry from NPC KNOWLEDGE, or the meaning of a clue already found), delivered as whispers of the dead. Do NOT invent new mechanical facts, locations, or items — only surface a truth that already exists in your briefing.`;
    } else if (mythosCast.outcome === "fumble") {
      mythosDirective = `MYTHOS BACKLASH (authoritative): ${resolvedActor.name} 施展「${mythosSpell.zh}」大失敗，禁咒反噬（額外理智損失已由系統扣除，共 −${mythosCast.sanLoss} SAN）. Narrate an EXTREME, terrifying manifestation — the magic twists back on the caster: visions, wrongness, something noticing them. Do NOT apply further mechanical harm; the system already has.`;
    } else {
      mythosDirective = `MYTHOS SPELL: ${resolvedActor.name} 施展「${mythosSpell.zh}」失敗——咒文散逸，代價仍已付出（${costNote}）. Narrate the fizzle: the words falter, the power slips away, the toll on mind and body remains.`;
    }

    const summary =
      mythosCast.outcome === "fumble"
        ? `大失敗 — 禁咒反噬！（${costNote}）`
        : succeeded
        ? mythosCast.outcome === "critical_success"
          ? `大成功 — 禁咒完美生效（${costNote}）`
          : `成功 — 禁咒生效（${costNote}）`
        : `失敗 — 咒文散逸，代價已付（${costNote}）`;
    roll = {
      requires_check: true,
      stat_used: mythosSpell.zh,
      target: mythosCast.target,
      d100_roll: mythosCast.roll,
      outcome: mythosCast.outcome === "fumble" ? "critical_failure" : mythosCast.outcome,
      hp_change: 0,
      san_change: -mythosCast.sanLoss, // informational — already applied above
      consequence_summary: summary,
      san_check: mythosSanCheck, // separate dice box, same as normal actions
    };
  } else {
    // Prying a safe open always takes a check, whatever words or skill were used:
    // 「我試著打開保險箱」 is still prying when that is the only way in.
    const prying = !!locationGraph && !!locState && movement.kind === "local" && checkKindOf(actionText, forcedSkill) !== "other" &&
      needsForce(actionText, locationGraph, locState, actorNode, clueCtxAt(actorNode));
    const rawRoll = withDice(dice, () => prying
      ? resolveAction("撬開", resolvedActor, sceneContext)
      : resolveAction(pureWalk ? "" : actionText, resolvedActor, sceneContext,
          forcedSkill ?? (movement.kind === "searchAt" ? "spot_hidden" : null), cluesPerformed.length > 0));
    roll = applyInfluenceImmunity(rawRoll, addressed);
    if (roll !== rawRoll) immuneName = addressed!.name;

    // Total SAN change = action's own SAN change + horror SAN-check loss (separate roll).
    const sanCheckLoss = roll?.san_check?.san_loss ?? 0;
    const totalSanChange = (roll?.san_change ?? 0) - sanCheckLoss;
    if (roll && resolvedActor && roll.requires_check && (roll.hp_change !== 0 || totalSanChange !== 0)) {
      const newHp = Math.max(0, resolvedActor.hp + roll.hp_change);
      const newSan = Math.max(0, resolvedActor.san + totalSanChange);
      actorDied = newHp <= 0;
      actorBroke = newSan <= 0;
      await admin.from("characters")
        .update({ hp: newHp, san: newSan })
        .eq("id", resolvedActor.id).throwOnError();
      resolvedActor.hp = newHp;
      resolvedActor.san = newSan;
    }
  }

  // Save action to story_logs, with the dice result attached to the action entry.
  // Capture its created_at: it is the FIRST story_log of this turn, so every
  // mechanical row that follows (travel, items, SAN media, unlocks) has
  // created_at >= this — the prelude query below uses it to stream the
  // mechanics to the client BEFORE the GM narration (variant B).
  const { data: actionRow } = await admin.from("story_logs").insert({
    room_id: roomId,
    round_number: room.current_round,
    entry_type: "action",
    player_id: user.id,
    character_id: resolvedActor.id,
    content: actionText,
    roll_result: roll,
  }).select("created_at").single().throwOnError();
  turnStartedAt = actionRow?.created_at ?? null;

  // Contested-attack damage feedback (written after the action so it reads in order).
  if (attackSystemLog) {
    await admin.from("story_logs").insert({
      room_id: roomId,
      round_number: room.current_round,
      entry_type: "system",
      content: attackSystemLog,
    }).throwOnError();
  }

  // NOTE: the legacy free-text "key location" search-reveal mechanic was retired
  // with the old `locations` array. Reveal images/text now live on location-graph
  // nodes (node_image/node_text) and evidence (reveal_image/reveal_text); the
  // graph's evidence/entry handling below surfaces them to players on a search.

  let travelDirective: TravelDirective | null = null;
  const locationLedgerEntries: LedgerEntry[] = [];
  let locationFiredEncounters: NpcEncounter[] = [];
  let locationProgress = !!prepared?.discovered.length;
  const mapRows: { room_id: string; round_number: number; entry_type: string; content: string; media_url?: string }[] = [];
  function mapEvent(content: string, round = room!.current_round) {
    mapRows.push({ room_id: roomId, round_number: round, entry_type: "system", content });
  }
  const turnMedia: { label: string; text: string }[] = [];
  function mapMedia(image: string | undefined, text: string | undefined, fallback: string) {
    if (text?.trim()) turnMedia.push({ label: fallback, text: text.trim() });
    if (image?.trim() || text?.trim()) mapRows.push({ room_id: roomId, round_number: room!.current_round,
      entry_type: "location_media", content: text?.trim() || fallback, ...(image?.trim() ? { media_url: image.trim() } : {}) });
  }
  async function publishMapRows() {
    if (mapRows.length) await admin.from("story_logs").insert(mapRows.splice(0)).throwOnError();
  }
  function recordUnlocks(nodes: LocationNode[], round: number) {
    if (!nodes.length) return;
    locationProgress = true;
    mapEvent(`🗺 新地點解鎖：${nodes.map(label).join("、")}`, round);
    for (const node of nodes) locationLedgerEntries.push({
      turn: round, type: "event", character: resolvedActor.name, fact: `解鎖新地點「${label(node)}」`,
    });
  }
  function refreshMap(round: number, progress: ObjectiveProgress, phase: "action" | "late" | "wrap"): boolean {
    if (!locationGraph || !locState) return false;
    const { unlocked, encounters } = refreshLocationProgress(locationGraph, locState, round, progress, actorNode, npcRoster, phase, npcStateNow);
    recordUnlocks(unlocked, round);
    if (phase === "action") locationFiredEncounters = encounters;
    let movedNpcStates = false;
    for (const enc of encounters) {
      if (isNpcDead(enc.npc, npcRoster, npcStateNow)) continue;
      locationProgress = true;
      const name = npcDisplayName(enc.npc, npcRoster);
      mapEvent(`⚡ NPC 事件觸發：${name}`, round);
      locationLedgerEntries.push({ turn: round, type: "event", character: name, fact: "發生了一次接觸。", node: actorNode ?? undefined });
      const npcKey = npcStateKey(enc.npc, npcRoster);
      if (!hasPlacementFor(npcKey) && actorNode && locState.status[actorNode] === "unlocked") {
        const cur = npcStateEntry(npcKey, npcRoster, npcStateNow);
        if (cur?.at_node && cur.at_node !== actorNode) {
          const states = { ...npcStateNow };
          putNpcState(states, npcKey, { ...cur, at_node: actorNode });
          npcStateNow = states;
          movedNpcStates = true;
        }
      }
    }
    return movedNpcStates;
  }
  function enterActor(node: LocationNode) {
    const { firstVisit } = enterLocation(locationGraph!, locState!, resolvedActor.id, node, room!.current_round, false);
    actorNode = node.id;
    locationProgress = true;
    mapEvent(`📍 ${resolvedActor.name} 前往：${label(node)}`);
    locationLedgerEntries.push({ turn: room!.current_round, type: "event", character: resolvedActor.name,
      fact: `抵達「${label(node)}」`, node: node.id });
    if (firstVisit) mapMedia(node.node_image, node.node_text, `📍 你抵達了「${label(node)}」。`);
    return { kind: "arrived" as const, node, firstVisit };
  }
  if (prepared?.fresh && locationGraph) {
    const start = locationGraph.nodes.find(n => n.id === origin);
    if (start) mapMedia(start.node_image, start.node_text, `📍 你身處「${label(start)}」。`);
  }
  recordUnlocks(prepared?.unlocked ?? [], room.current_round);

  // Party-wide soft inventory (context for the GM; never gates progression).
  // Commit awards and their evidence IDs together before publishing pickup rows.
  let inventory: InventoryItem[] = coerceInventory((room as any).inventory);
  const evidenceAwardedThisTurn: { name: string; id: string }[] = [];

  // === PURSUIT === facts for the GM, plus the one place a chase is started.
  const chaseLines: string[] = [];
  const npcsStandingAt = (node: string | null): string[] =>
    locationGraph && locState && node
      ? evaluateNpcPlacements(locationGraph, locState, room.current_round, objProgress, node, npcRoster)
      : [];
  const beginPursuit = (from: string | null, to: string, npcs: string[]): void => {
    if (!locationGraph || !locState || !from || from === to) return;
    // It has no reason to leave while somebody else is still in reach.
    const othersThere = sortedByDex.some((c: any) =>
      c.id !== resolvedActor.id && c.hp > 0 && c.san > 0 && positionOf(locState!, c.id, locationGraph) === from);
    if (othersThere) return;
    const off = startChases(locState, npcs, to, room.current_round, npcRoster, (ref) => {
      const declared: any = resolveNpc(ref, scenarioNpcs);
      return !isNpcDead(ref, npcRoster, npcStateNow) && isNpcHostile(npcStateEntry(ref, npcRoster, npcStateNow), coerceDisposition(declared?.disposition)) ? coerceChase(declared?.chase) : "none";
    });
    for (const ref of off) {
      const name = npcDisplayName(ref, npcRoster);
      chaseLines.push(`${name} is COMING AFTER ${resolvedActor.name} but has NOT arrived: show it only as distant pursuit (footsteps, a shape far behind). It cannot touch anyone this turn.`);
      console.info(`[npc:chase] room=${roomId} round=${room.current_round} ${name} ${from} → ${to}`);
      mapEvent(`👣 ${name} 正在追來。`);
    }
  };

  /** Put a clue in the party's bag, with everything that comes with it. */
  function awardClue(ev: EvidenceDef, ledger: LedgerEntry[]) {
    locState!.evidence_found.push(ev.id);
    locationProgress = true;
    evidenceAwardedThisTurn.push({ name: ev.name, id: ev.id });
    inventory = addEvidenceItem(inventory, ev.name, ev.id, room!.current_round);
    mapEvent(`📦 取得物品：${ev.name}`);
    mapMedia(ev.reveal_image, ev.reveal_text, `🔍 你取得了「${ev.name}」。`);
    ledger.push({
      turn: room!.current_round, type: "clue", character: resolvedActor?.name ?? "Unknown",
      fact: `取得證物「${ev.name}」`, node: actorNode ?? undefined,
    });
  }

  if (locationGraph && locState) {
    for (const a of caughtUp) {
      const place = locationGraph.nodes.find((n) => n.id === a.at);
      chaseLines.push(`${npcDisplayName(a.npc, npcRoster)} has CAUGHT UP and is now at ${place ? label(place) : a.at}.`);
      mapEvent(`👣 ${npcDisplayName(a.npc, npcRoster)} 追上來了。`);
    }
    // Listed before the move: arriving can flip the creator's schedule.
    const npcsBeforeMove = npcsStandingAt(origin);
    if (movement.kind === "walk" || movement.kind === "searchAt") {
      travelDirective = enterActor(movement.node);
      beginPursuit(origin, movement.node.id, npcsBeforeMove);
    }
    else if (movement.kind === "declined") travelDirective = movement.wall ?? { kind: "refused" };
    else if (movement.kind === "leaveMap") travelDirective = { kind: "off_graph" };

    // 2. EVIDENCE — a passed check can award clues at the current location. A
    //    generic search reveals search-obtainable clues; a specific action
    //    (e.g. 破壞電腦) reveals the clue whose 取得方式 it matches.
    const passedCheck =
      !!roll?.requires_check &&
      (roll.outcome === "success" || roll.outcome === "critical_success");
    const checkPermits = permitsEvidence(movement, passedCheck, travelDirective?.kind === "arrived" ? actorNode : null);
    if (!attackIntent && !mythosCast && (checkPermits || cluesPerformed.length > 0)) {
      const isSearch = movement.kind === "searchAt" || (movement.kind === "local" && movement.search);
      const performed = performedClues(actionText, locationGraph, locState, actorNode, clueCtxAt(actorNode), passedCheck);
      const matched = checkPermits
        ? [...matchEvidence(actionText, locationGraph, locState, isSearch, actorNode, clueCtxAt(actorNode)), ...performed]
        : performed.filter((e) => cluesPerformed.includes(e.id));
      const found = Array.from(new Map(matched.map((e) => [e.id, e])).values());
      for (const ev of found) awardClue(ev, locationLedgerEntries);
    }

    const movedNpcStates = refreshMap(room.current_round, objProgress, "action");
    locState.stuck_counter = locationProgress ? 0 : locState.stuck_counter + 1;
    await admin.from("rooms").update({ location_state: locState,
      ...(evidenceAwardedThisTurn.length ? { inventory } : {}),
      ...(movedNpcStates ? { npc_states: npcStateNow } : {}),
    }).eq("id", roomId).throwOnError();
    await publishMapRows();
  }

  // === FIRST AID — heals a TARGET (any roster member, including self) ===
  // Tied to the 急救 skill check the actor just rolled. Each character may only
  // be healed once per "scene" (approximated by round number — resets when the
  // round advances), preventing chain-healing from trivializing damage.
  type FirstAidResolution = NonNullable<NonNullable<GMAIInput["resolution"]>["firstAid"]>;
  let firstAidResult: FirstAidResolution | null = null;
  if (roll?.stat_used === "急救" && (roll.outcome === "success" || roll.outcome === "critical_success")) {
    const explicitSelf = /(?:為|替|幫|給)\s*(?:自己|自身)|(?:自己|自身)的?傷|我的傷/.test(actionText);
    const namedPc = !explicitSelf && sortedByDex.find(c => c.id !== resolvedActor.id && actionText.includes(c.name));
    const namedNpc = !explicitSelf && !namedPc && scenarioNpcs.find(n => actionText.includes(n.name));
    if (namedNpc) {
      firstAidResult = { targetName: namedNpc.name, healed: 0, newHp: 0, maxHp: 0, blockedReason: "npc_target" };
      roll.consequence_summary = `對 ${namedNpc.name} 的包紮未改變調查員生命值。`;
    } else {
      const targetChar = namedPc || resolvedActor;
      const maxHp = Math.floor((targetChar.con + targetChar.siz) / 10);
      const rawLog = room.first_aid_log as { round: number; healed: string[] } | null;
      const healedThisScene = rawLog && rawLog.round === room.current_round ? rawLog.healed : [];
      let firstAidNote: string;
      let blockedReason: FirstAidResolution["blockedReason"] = null;
      let healed = 0;

      if (namedPc && locationGraph && locState && positionOf(locState, namedPc.id, locationGraph) !== actorNode) {
        blockedReason = "target_absent";
        firstAidNote = `${targetChar.name} 不在此處，無法進行急救。`;
      } else if (targetChar.hp <= 0) {
        blockedReason = "target_down";
        firstAidNote = `${targetChar.name} 已倒下（HP 0），急救無法使其恢復行動。`;
      } else if (healedThisScene.includes(targetChar.name)) {
        blockedReason = "already_treated";
        firstAidNote = `${targetChar.name} 在這個場景已經接受過急救，這次沒有額外效果。`;
      } else if (targetChar.hp >= maxHp) {
        blockedReason = "full_hp";
        firstAidNote = `${targetChar.name} 目前生命值已滿（HP ${targetChar.hp}/${maxHp}），這次沒有額外效果。`;
      } else {
        const newHp = Math.min(maxHp, targetChar.hp + withDice(dice, () => rollFirstAidHeal(roll!.outcome!)));
        healed = newHp - targetChar.hp;
        await admin.from("characters").update({ hp: newHp }).eq("id", targetChar.id).throwOnError();
        targetChar.hp = newHp;

        await admin.from("rooms").update({
          first_aid_log: { round: room.current_round, healed: [...healedThisScene, targetChar.name] },
        }).eq("id", roomId).throwOnError();

        firstAidNote = `🩹 ${resolvedActor.name} 為 ${targetChar.name} 進行急救，恢復 ${healed} HP（${newHp}/${maxHp}）。`;
        attackLedgerEntries.push({ turn: room.current_round, type: "event", character: resolvedActor.name,
          fact: `為 ${targetChar.name} 急救，恢復 ${healed} HP` });
      }
      firstAidResult = { targetName: targetChar.name, healed, newHp: targetChar.hp, maxHp, blockedReason };
      roll.consequence_summary = firstAidNote;
      await admin.from("story_logs").insert({
        room_id: roomId,
        round_number: room.current_round,
        entry_type: "system",
        content: firstAidNote,
      }).throwOnError();
    }
  }

  if (roll && addressed && canCalm(roll, social)) {
    const key = addressed.key.slice(4);
    const maxHp = resolveNpc(key, scenarioNpcs)?.hp ?? 10;
    const cur = npcStateEntry(key, npcRoster, npcStateNow) ?? { hp: maxHp, max_hp: maxHp, alive: true };
    const { at_node: _drop, ...rest } = cur;
    const states = { ...npcStateNow };
    putNpcState(states, key, { ...rest, stance: "neutral" });
    npcStateNow = states;
    await admin.from("rooms").update({ npc_states: npcStateNow }).eq("id", roomId).throwOnError();
    authorizedCalm = addressed.key;
    const fact = `${addressed.name} 被安撫下來，不再敵對。`;
    await admin.from("story_logs").insert({ room_id: roomId, round_number: room.current_round, entry_type: "system", content: `🕊 ${fact}` }).throwOnError();
    attackLedgerEntries.push({ turn: room.current_round, type: "event", character: addressed.name, fact });
  }

  // === NPC AGGRESSION (server-authoritative) ===
  // Hostile NPCs present in the scene attack a player ONCE per round, using the
  // same resolveAttack machinery players use (to-hit vs 閃避, damage + STR/SIZ
  // bonus, crit, fumble). The GM only narrates the outcomes computed here.
  const npcActionLines: string[] = [];
  const npcStruckThisTurn = new Set<string>(); // state keys — a victim's counter-attack shows here
  let attacksDone = 0;
  async function resolveSceneAggression() {
    // Split-party: the narrated scene is the ACTOR's node. Use the shared
    // presence rule on map scenarios so only NPCs confirmed at actorNode
    // (placed here OR unplaced with valid at_node === actorNode) attack.
    const sceneRefs = locationGraph && locState
      ? npcsPresentAt(locationGraph, locState, room.current_round, objProgress, actorNode, npcRoster, npcStateNow)
      : Array.from(new Set(Object.keys(npcStateNow).map((ref) => npcStateKey(ref, npcRoster))));

    const states: Record<string, NpcRuntimeState> = { ...npcStateNow };
    const MAX_NPC_ATTACKS = 3;

    for (const ref of sceneRefs) {
      if (attacksDone >= MAX_NPC_ATTACKS) break;
      const key = npcStateKey(ref, npcRoster);
      const st: any = states[key] ?? npcStateEntry(ref, npcRoster, states);
      const declared: any = resolveNpc(ref, scenarioNpcs);
      const disposition = coerceDisposition(declared?.disposition);
      const alive = st?.alive !== false;
      const hostile = isNpcHostile(st, disposition); // stance override → legacy → disposition
      const lastRound = st?.last_attack_round ?? -1;
      if (!alive || !hostile || lastRound >= room.current_round) continue;

      // Target: co-located characters only (solo-combat rule — being alone in
      // the scene means facing it alone). Prefer the acting player.
      let living = sortedByDex.filter((c: any) => c.hp > 0 && c.san > 0);
      if (locationGraph && locState && actorNode) {
        living = eligibleCombatTargets(living, locState, actorNode, locationGraph)
          .filter((c: any) => c.san > 0);
      }
      if (living.length === 0) break;
      const target =
        living.find((c: any) => c.id === resolvedActor.id) ??
        living[Math.floor(dice() * living.length)];

      const maxHp = st?.max_hp ?? (typeof declared?.hp === "number" ? declared.hp : 10);
      const curNpc = st ?? { hp: maxHp, max_hp: maxHp, alive: true };
      const npcName = npcDisplayName(ref, npcRoster);
      const profile = {
        str: declared?.str, siz: declared?.siz, dex: declared?.dex,
        skills: declared?.skills ?? null, armed: declared?.armed === true,
      };
      const result = withDice(dice, () => resolveAttack(
        npcAsAttacker(profile), dodgeValueOf(target), npcAttackType(profile), target.name, false,
      ));

      // The 閃避 the server rolled for the target — shown, so a player can see
      // the reaction happened instead of wondering why they never got one.
      const dodgeNote = result.crit ? "重擊，無法閃避，"
        : result.dodge_roll != null ? `閃避 ${result.dodge_roll}／需 ${result.dodge_target} 以下，` : "";
      let logLine: string;
      if (result.damage > 0) {
        const newHp = Math.max(0, target.hp - result.damage);
        await admin.from("characters").update({ hp: newHp }).eq("id", target.id).throwOnError();
        target.hp = newHp; // keep roster in sync for turn-advance & all-dead checks
        logLine = newHp > 0
          ? `💢 ${target.name} 被 ${npcName} 的${result.skill_label}攻擊命中（${dodgeNote}−${result.damage} HP，剩餘 ${newHp}）`
          : `☠ ${target.name} 被 ${npcName} 擊倒（${dodgeNote}−${result.damage} HP）。`;
        npcActionLines.push(`${npcName} attacked ${target.name} and HIT for ${result.damage} damage${newHp <= 0 ? ` — ${target.name} is DOWN` : ""}.`);
        attackLedgerEntries.push({
          turn: room.current_round, type: newHp <= 0 ? "death" : "event", character: target.name,
          fact: newHp <= 0 ? `被 ${npcName} 擊倒` : `被 ${npcName} 攻擊（−${result.damage} HP）`,
        });
        putNpcState(states, key, { ...curNpc, stance: "hostile", last_attack_round: room.current_round });
      } else if (result.fumble) {
        const selfDmg = withDice(dice, () => rollInjuryDamage("minor")).amount; // 1d2
        const nHp = Math.max(0, curNpc.hp - selfDmg);
        putNpcState(states, key, { ...curNpc, hp: nHp, alive: nHp > 0, stance: "hostile", last_attack_round: room.current_round });
        logLine = `💥 ${npcName} 攻擊大失敗，反傷自己（−${selfDmg} HP）。`;
        npcActionLines.push(`${npcName} fumbled its attack and hurt itself.`);
      } else {
        logLine = result.dodged
          ? `🌀 ${target.name} 閃避了 ${npcName} 的攻擊（閃避 ${result.dodge_roll}／需 ${result.dodge_target} 以下）。`
          : `✖ ${npcName} 的攻擊落空。`;
        npcActionLines.push(result.dodged
          ? `${npcName} attacked ${target.name}, who DODGED.`
          : `${npcName} attacked ${target.name} but MISSED.`);
        putNpcState(states, key, { ...curNpc, stance: "hostile", last_attack_round: room.current_round });
      }


      attacksDone++;
      npcStruckThisTurn.add(key);
      combatSettled.add(`PC:${target.id}`);
      if (result.fumble) combatSettled.add(`NPC:${key}`);
      await admin.from("rooms").update({ npc_states: states }).eq("id", roomId).throwOnError();
      await admin.from("story_logs").insert({
        room_id: roomId, round_number: room.current_round, entry_type: "system", content: logLine,
      }).throwOnError();
    }

    npcStateNow = states;
  }
  await resolveSceneAggression();

  // Advance turn — skip characters who are dead (HP<=0 or SAN<=0). nextActor = now-active character.
  let { nextActor, nextPlayerId, nextRound } = pickNextTurn(
    sortedByDex,
    currentIndex,
    room.current_round,
    user.id,
  );

  // Clear old choices immediately (and persist location state if active).
  // Keep current_turn_player_id / current_round on the acting player until all
  // post-narration mutations and ending checks finish (single final handoff).
  await admin.from("rooms").update({
    current_choices: [],
    current_choices_for_player_id: null,
  }).eq("id", roomId).throwOnError();

  // Fetch enough entries to cover several full rounds of narration. We fetch
  // more than we need so that after filtering to narrative-only entries we
  // still have a rich recent history. System entries (dice results, HP changes,
  // round markers, location media) are excluded — the GM only needs the
  // story narrative, not mechanical bookkeeping noise.
  const { data: logs } = await supabase
    .from("story_logs")
    .select("entry_type, content, characters(name)")
    .eq("room_id", roomId)
    .order("created_at", { ascending: false })
    .limit(40);

  const narrativeLogs = (logs ?? [])
    .reverse()
    .filter((l: any) => l.entry_type === "action" || l.entry_type === "gm_response")
    // Keep failed narration and its unverified request out of later judgments.
    .filter((l, i, history) => {
      const reply = l.entry_type === "action" ? history[i + 1] : l;
      return reply?.entry_type !== "gm_response" || !fallbackNotice.test(reply.content);
    });
  const fmtLog = (l: any) =>
    l.entry_type === "action" ? `[${l.characters?.name ?? "Player"}]: ${l.content}` : `[GM]: ${l.content}`;
  const storyLogSoFar = narrativeLogs.slice(-16).map(fmtLog);

  // What the players had already been shown before this turn. The opening is
  // written by its own route, which must not touch location_state, so it is
  // read back here; a room older than clues_shown is caught up from its log.
  if (locationGraph && locState && (logs ?? []).length < 40) {
    const firstAction = narrativeLogs.findIndex((l: any) => l.entry_type === "action");
    const openingText = narrativeLogs.slice(0, firstAction < 0 ? undefined : firstAction).map((l: any) => l.content ?? "").join("\n");
    markCluesShown(locationGraph, locState, locState.visited[0], openingText);
  }
  if (locationGraph && locState && room.location_state && !Array.isArray((room.location_state as any).clues_shown)) {
    markCluesShown(locationGraph, locState, actorNode, narrativeLogs.map((l: any) => l.entry_type === "gm_response" ? l.content ?? "" : "").join("\n"));
  }

  // Split-party continuity guarantee: with 5+ players (or long narrations) the
  // acting character's own previous turn can slide out of the prompt's RECENT
  // TURNS window while OTHER scenes fill it. If so, pass their last
  // action+narration pair separately so the GM always remembers what THIS
  // character was doing. (The very last narrative entry is THIS turn's action —
  // search starts before it.)
  let actorLastScene: string | null = null;
  if (resolvedActor) {
    const windowStart = Math.max(0, narrativeLogs.length - 10); // buildTurnMessage sends last 10
    for (let i = narrativeLogs.length - 2; i >= 0; i--) {
      const l: any = narrativeLogs[i];
      if (l.entry_type === "action" && l.characters?.name === resolvedActor.name) {
        if (i < windowStart) {
          const pair = [fmtLog(l)];
          const next: any = narrativeLogs[i + 1];
          if (next?.entry_type === "gm_response") pair.push(fmtLog(next));
          actorLastScene = pair.join("\n");
        }
        break;
      }
    }
  }

  // Load the room's persistent memory (summary + ledger)
  const { data: roomMemory } = await supabase
    .from("rooms")
    .select("story_summary, story_ledger")
    .eq("id", roomId)
    .single();
  const storySummary: string | null = roomMemory?.story_summary ?? null;
  const storyLedger: LedgerEntry[] = Array.isArray(roomMemory?.story_ledger) ? roomMemory.story_ledger : [];

  const partyForAI = sortedByDex.map((c: any) => ({
    name: c.name,
    playerName: c.users?.username ?? null,
    background: c.background ?? null,
    dex: c.dex, hp: c.hp, san: c.san, mp: c.mp ?? 0,
    str: c.str, con: c.con, siz: c.siz, app: c.app,
    int: c.int, pow: c.pow, edu: c.edu, luck: c.luck,
  }));

  const scenario = (room as any).scenarios;
  const structuredNpcs: NpcEntry[] = Array.isArray(scenario?.npcs)
    ? scenario.npcs.filter((n: any) => n && typeof n === "object" && typeof n.name === "string" && typeof n.hp === "number") as NpcEntry[]
    : [];

  const gmContext: ScenarioGMContext | null = scenario ? {
    openingScene: scenario.opening_scene ?? null,
    npcs: structuredNpcs,
    objectives: resolveScenarioObjectives(scenario.objectives, scenario.winning_targets, scenario.each_player_targets),
    failureConditions: scenario.failure_conditions ?? null,
    failureTurnLimit: scenario.failure_turn_limit ?? null,
    endingConditions: scenario.ending_conditions ?? null,
    gmNotes: scenario.gm_notes ?? null,
    sourceDocument: scenario.source_document ?? null,
  } : null;

  // === DETERMINISTIC LEDGER POPULATION ===
  // Facts that must never be forgotten are appended here before the AI call.
  // The AI can also add up to 2 narrative facts via its `memory` field (below).
  const newLedgerEntries: LedgerEntry[] = [];
  const turnLabel = room.current_round;
  const actorName = resolvedActor?.name ?? "Unknown";

  if (roll?.requires_check) {
    const outcome = roll.outcome ?? "";
    const isInvestigation = ["偵查", "聆聽", "圖書館使用", "心理學", "神秘學", "spot_hidden", "library_use", "occult"].includes(roll.stat_used ?? "");

    if ((outcome === "critical_success" || outcome === "success") && isInvestigation) {
      newLedgerEntries.push({ turn: turnLabel, type: "clue", character: actorName, fact: `成功調查：${actionText.slice(0, 80)}` });
    }
    if (actorDied) {
      newLedgerEntries.push({ turn: turnLabel, type: "death", character: actorName, fact: `${actorName} 的 HP 歸零，已陣亡。` });
    }
    if (actorBroke) {
      newLedgerEntries.push({ turn: turnLabel, type: "san_break", character: actorName, fact: `${actorName} 的 SAN 歸零，精神崩潰。` });
    }
    if (roll.san_check && !roll.san_check.success) {
      newLedgerEntries.push({ turn: turnLabel, type: "event", character: actorName, fact: `遭遇恐怖（${roll.san_check.severity_label}），SAN −${roll.san_check.san_loss}。` });
    }
  }

  // Scene-tag this turn's scene-local facts with the actor's node (combat,
  // investigation, clue pickups all happened where the actor stands). Global
  // facts (unlocks, encounters) keep node undefined and never enter a scene
  // recap. Existing tags (set at the push site) are preserved.
  if (actorNode) {
    for (const e of [...newLedgerEntries, ...attackLedgerEntries]) {
      if (!e.node) e.node = actorNode;
    }
  }
  const updatedLedger = [...storyLedger, ...newLedgerEntries, ...attackLedgerEntries, ...locationLedgerEntries];

  // === OBJECTIVE STATUS (GM-only) ===
  // Tell the GM which objectives are already satisfied as of the start of this
  // turn, so it never re-narrates a completed goal as still pending (e.g. a key
  // already found), and what partial progress the judge has recorded on
  // multi-step goals, so narration stays consistent with it. GM-internal; the
  // "never reveal" rule itself is canonical in the system prompt (lib/ai/gm.ts).
  // Lives in the per-turn message since progress changes.
  const objectiveDefs = resolveScenarioObjectives(
    scenario?.objectives,
    scenario?.winning_targets,
    scenario?.each_player_targets
  );
  // Read at call time: a fight or a pickup this turn changes what holds.
  const goalContext = (): GoalContext => ({
    state: locState, graph: locationGraph, npcStates: npcStateNow, round: room.current_round, roster: npcRoster, node: actorNode,
  });
  const cachedObjectives: Objective[] = Array.isArray(room.objectives) ? room.objectives : [];
  const hasGoalRules = objectiveDefs.some((o) => goalJudge(o) !== "ai");
  // The room caches its objectives at the end of the first turn. Rules already
  // bind that turn, so the GM must hear about them.
  const objList = withGoalRules(cachedObjectives.length ? cachedObjectives : hasGoalRules ? objectiveDefs : [], objectiveDefs);
  let objectiveDirective: string | null = null;
  if (objList.length > 0) {
    const settled = settleGoals(objList, objProgress, goalContext());
    const known: ObjectiveProgress = { ...objProgress };
    for (const id of settled) known[id] = { done: true, round: room.current_round, character: null };
    let held = false, kept = false;
    const lines = objList.map((o) => {
      const entry = known[o.id];
      if (goalJudge(o) === "keep") {
        kept = true;
        return `- [${goalLost(o, known, goalContext()) ? "已失敗" : "必須維持到最後"}] ${o.text}`;
      }
      if (entry?.done) return `- [已完成] ${o.text}`;
      const judge = goalJudge(o);
      const blocked = judge === "auto" || (judge === "gate" && !goalReady(o, known, goalContext()));
      held ||= blocked;
      return `- [未完成${blocked ? "｜條件未齊" : ""}${entry?.note ? `｜進度：${entry.note}` : ""}] ${o.text}`;
    });
    objectiveDirective =
      `OBJECTIVE TRACKER (GM-internal, see OBJECTIVE RULE):\n${lines.join("\n")}\n` +
      `Treat "已完成" goals as DONE: do not re-introduce them, hint they are unmet, or make players redo them. Treat recorded 進度 as having happened. Steer the unfinished ones only through natural play.` +
      (held ? ` A goal marked "條件未齊" CANNOT be achieved this turn: if the player attempts it, narrate the attempt falling short for a reason inside the scene, never as accomplished, and never mention conditions or rules.` : "") +
      (kept ? ` A goal marked "必須維持到最後" is never accomplished by an action; it only has to still be true at the end. "已失敗" is lost for good: let the story carry that loss, never offer to undo it or call it a failed goal.` : "");
  }

  // Location directive — authoritative state + travel/stuck narration orders.
  // Split-party scene context: the acting character's node (post-travel), the
  // NEXT actor's node (their choices bind to THAT scene), and everyone's
  // whereabouts so the GM never shows absent characters in the scene.
  const nextActorNode =
    locationGraph && locState && nextActor
      ? positionOf(locState, nextActor.id, locationGraph)
      : null;
  // Split party: the next actor's choices come from the isolated scene-locked
  // call, so the narrating GM is asked for none. Declared here (before the AI
  // input is built) because the response validator must know not to require 3.
  const nextIsElsewhere = !!(
    nextActor && resolvedActor && nextActor.id !== resolvedActor.id &&
    locationGraph && locState && nextActorNode && nextActorNode !== actorNode
  );
  const sceneCtx: SceneContext | null =
    locationGraph && locState && resolvedActor
      ? {
          actorName: resolvedActor.name,
          actorNode,
          nextName: nextActor?.name ?? resolvedActor.name,
          nextNode: nextActorNode ?? actorNode,
          whereabouts: sortedByDex.map((c: any) => ({
            name: c.name,
            node: positionOf(locState!, c.id, locationGraph!),
          })),
          // Scene memory: the last few ledger facts that happened AT this node,
          // so returning to a room keeps its physical state (the opened drawer
          // stays open even after other rooms' turns interleaved).
          sceneFacts: actorNode
            ? updatedLedger
                .filter((e) => e.node === actorNode)
                .slice(-5)
                .map((e) => `[T${e.turn}] ${e.character}: ${e.fact}`)
            : [],
          // The NEXT actor's scene history, so the GM's 3 choices can follow
          // that room's own story instead of repeating generic filler.
          nextSceneFacts: nextActorNode && nextActorNode !== actorNode
            ? updatedLedger
                .filter((e) => e.node === nextActorNode)
                .slice(-4)
                .map((e) => `[T${e.turn}] ${e.character}: ${e.fact}`)
            : [],
        }
      : null;
  const locationDirective =
    locationGraph && locState
      ? buildLocationBlock(
          locationGraph,
          locState,
          travelDirective,
          locState.stuck_counter >= 3
            ? locationGraph.nodes.find((n) => n.id === (actorNode ?? locState!.current))?.stuck_hint || null
            : null,
          room.current_round,
          locationFiredEncounters,
          objProgress,
          npcRoster,
          sceneCtx,
          false,
          npcStateNow,
        )
      : null;

  // NPC status for the GM prompt — attach display names since state may be
  // keyed by stable id rather than name.
  const npcStatesForPrompt = Object.keys(npcStateNow).length
    ? Object.fromEntries(
        Object.entries(npcStateNow).map(([key, v]) => {
          const presence = locationGraph && locState
            ? resolveNpcPresence(locationGraph, locState, room.current_round, objProgress, key, npcRoster, npcStateNow)
            : null;
          const present = !presence || presence.kind === "unanchored"
            ? undefined
            : presence.kind === "at" && presence.node === actorNode;
          return [
            key,
            {
              ...v,
              name: npcDisplayName(key, npcRoster),
              // Effective hostility (stance ?? legacy ?? disposition) so the GM
              // narrates a hostile NPC as hostile even on turns it doesn't swing.
              hostile: isNpcHostile(v, coerceDisposition((resolveNpc(key, scenarioNpcs) as any)?.disposition)),
              ...(present !== undefined ? { present } : {}),
            },
          ];
        })
      )
    : null;

  // === NPC KNOWLEDGE (gated info reveals) ===
  // For each scenario NPC, include only knowledge entries whose 解鎖條件 gate is
  // currently satisfied (same grammar as location unlocks). Locked entries are
  // omitted entirely, so the GM literally cannot reveal them yet.
  const npcKnowledgeLines: string[] = [];
  // Only people who can answer: alive and in this scene, or named in a call.
  const calling = /電話|致電|來電|撥給|通話|傳訊|簡訊|訊息|聯絡|聯繫/.test(actionText);
  const canAnswer = (ref: string, name: string): boolean => {
    if (isNpcDead(ref, npcRoster, npcStateNow)) return false;
    if (!locationGraph || !locState || (calling && actionText.includes(name))) return true;
    const at = resolveNpcPresence(locationGraph, locState, room.current_round, objProgress, ref, npcRoster, npcStateNow);
    return at.kind === "unanchored" || (at.kind === "at" && at.node === actorNode);
  };
  for (const n of scenarioNpcs as Array<any>) {
    if (!canAnswer(n.id ?? n.name, n.name)) continue;
    const entries: any[] = Array.isArray(n?.knowledge) ? n.knowledge : [];
    const available = entries.filter((k) => {
      const topic = typeof k?.topic === "string" ? k.topic.trim() : "";
      const info = typeof k?.info === "string" ? k.info.trim() : "";
      if (!topic || !info) {
        // `info` is the canonical field (NpcKnowledge in lib/ai/gm.ts, written
        // by NpcRosterEditor, aliased from `content` on import). A row that
        // reached the DB with the wrong key used to vanish here without a
        // trace — the NPC simply knew nothing, and nothing said why.
        const wrongKey = ["content", "text", "answer", "detail"].find(
          (key) => typeof k?.[key] === "string" && k[key].trim()
        );
        console.warn(
          `[npc:knowledge] dropped an entry for ${n?.name ?? "(unnamed NPC)"}` +
          (wrongKey
            ? `: it uses "${wrongKey}" instead of "info". Rename the field in the scenario's NPC knowledge.`
            : `: missing ${!topic ? "topic" : "info"}.`)
        );
        return false;
      }
      const when: string[][] = Array.isArray(k?.when) ? k.when : [];
      return evalUnlockConditions(when, locState, locationGraph, room.current_round, objProgress);
    });
    if (available.length === 0) continue;
    const lines = available
      .map((k) => `  · 當玩家向他/她問及「${k.topic.trim()}」→ 透露：${k.info.trim()}`)
      .join("\n");
    npcKnowledgeLines.push(`- ${n.name}：\n${lines}`);
  }
  const npcKnowledgeDirective = npcKnowledgeLines.length
    ? `NPC KNOWLEDGE (authoritative — the ONLY information each NPC may give, and ONLY when a player actually talks to THAT NPC and asks/brings up the matching topic in some form; match the player's meaning, not exact words). Asking is enough: a plain question needs no dice check, and this list applies on turns without one. Reveal it naturally in the NPC's own voice when the topic genuinely comes up. Answer ONLY the topic asked about and stop there, even when another entry would be helpful or belongs to the same business: the rest waits until somebody asks. Do NOT volunteer it unprompted, do NOT reveal an entry whose topic the player did not raise, and do NOT invent NPC knowledge beyond this list — anything not listed is either unknown to the NPC or not yet unlocked:\n${npcKnowledgeLines.join("\n")}`
    : null;

  // === SCENE REACTION (violence has witnesses) — lib/ai/scene-reaction.ts ===
  // Witnesses are the NPCs the server KNOWS stood in the scene when the blow
  // fell: placed at the actor's node (combat snapshot, pre-travel), alive, not
  // the victim, and not hostile — a hostile NPC's part is its own attack (NPC
  // ACTIONS). Unplaced NPCs have no known position; the directive leaves
  // "anyone else the story has in this scene" to the GM.
  let sceneReactionDirective: string | null = null;
  if (violence && resolvedActor) {
    const v = violence;
    const victimKey = v.victimIsNpc ? (targetNpcKey ?? mythosKey) : null;
    const victimFightsBack = v.victimIsNpc &&
      fightsBack(coerceDisposition((resolveNpc(victimKey!, scenarioNpcs) as any)?.disposition));
    const victimStruckBack = victimKey != null && npcStruckThisTurn.has(victimKey);
    const witnesses = Array.from(combatPlacedKeys)
      .filter((key) => key !== victimKey)
      .filter((key) => {
        const st = npcStateEntry(key, npcRoster, npcStateNow);
        if (st?.alive === false) return false;
        return !isNpcHostile(st, coerceDisposition((resolveNpc(key, scenarioNpcs) as any)?.disposition));
      })
      .map((key) => npcDisplayName(key, npcRoster));
    sceneReactionDirective = buildSceneReactionDirective({
      actor: resolvedActor.name,
      victim: v.victim,
      victimIsNpc: v.victimIsNpc,
      victimHurt: v.hurt,
      victimDown: v.victimIsNpc
        ? npcStateEntry(victimKey!, npcRoster, npcStateNow)?.alive === false
        : (targetChar?.hp ?? 1) <= 0,
      victimFightsBack,
      victimStruckBack,
      witnesses,
    });
    console.info(
      `[scene:reaction] room=${roomId} round=${room.current_round} actor=${resolvedActor.name} victim=${v.victim} ` +
      `npc=${v.victimIsNpc} fights_back=${victimFightsBack} struck_back=${victimStruckBack} witnesses=${JSON.stringify(witnesses)}`
    );
  }

  // Somebody has reached the place an ending waits at, others have not: the GM
  // must not wrap the story up on its own.
  const party = sortedByDex.filter((c: any) => c.hp > 0 && c.san > 0);
  const waitPlace = locationGraph && locState
    ? endingWaitingAt(
        coerceEndings(scenario?.endings), locState, locationGraph,
        npcStateNow as Record<string, { alive: boolean }>,
        endingProgress(objList, objProgress as Record<string, { done?: boolean }>, goalContext()),
        room.current_round, npcRoster, party.map((c: any) => c.id),
      )
    : null;
  const stillAway = waitPlace
    ? party.filter((c: any) => positionOf(locState!, c.id, locationGraph!) !== waitPlace).map((c: any) => c.name)
    : [];
  const placeLabel = (id: string | null): string => {
    const node = locationGraph?.nodes.find((n) => n.id === id);
    return node ? label(node) : "";
  };
  const gatherNote = stillAway.length
    ? `\nPARTY NOT TOGETHER: ${stillAway.join("、")} has not reached ${placeLabel(waitPlace)} yet. The story is NOT over: do not narrate anyone being finally safe, going home, or an epilogue.`
    : "";

  // The start place is never "arrived at"; the opening plays its first-visit
  // beat. If that failed (AI down → placeholder opening), round 1 still can.
  const startPlace = locationGraph?.nodes.find((n) => n.initial === "unlocked");
  const startBeatNote = room.current_round <= 1 && startPlace?.on_enter && actorNode === startPlace.id
    ? `\nSTARTING BEAT (GM-internal): the opening scene should already have shown this. If RECENT TURNS does not show it, make it happen now; if it does, do not repeat it: ${startPlace.on_enter}`
    : "";

  // === NPC EXITS === decided before the narration: who may leave, and where to.
  const exitInput: NpcExitInput | null = locationGraph && locState ? {
    graph: locationGraph, state: locState, round: room.current_round, progress: objProgress,
    roster: npcRoster, npcStates: npcStateNow, actorNode, players: party, label,
    busy: new Set<string>([
      ...Array.from(combatSettled).filter((k) => k.startsWith("NPC:")).map((k) => k.slice(4)),
      ...Array.from(npcStruckThisTurn),
      ...(authorizedCalm ? [authorizedCalm.slice(4)] : []),
      ...locationFiredEncounters.map((e) => npcStateKey(e.npc, npcRoster)),
      ...(locState.pending_beats ?? []).filter((p) => p.node === actorNode && typeof p.beat === "number")
        .map((p) => npcStateKey(locationGraph.npc_encounters[p.beat as number].npc, npcRoster)),
    ]),
    isHostile: (key) => isNpcHostile(npcStateEntry(key, npcRoster, npcStateNow),
      coerceDisposition((resolveNpc(key, scenarioNpcs) as any)?.disposition)),
  } : null;
  const exitPermit: NpcExitPermit | null = exitInput && npcExitPermit(exitInput);
  // The last narration heard at `origin` says nothing about a place just entered.
  const peopleNote = exitInput ? npcComingsAndGoings(exitInput, actorNode === origin ? sceneContext : "") : null;

  // === ITEMS THE STORY MAY HAND OVER === What the GM's narration is allowed to
  // put in the actor's hands. It reports back in "obtained"; acceptObtained decides.
  const checkOutcome = roll?.requires_check ? roll.outcome : null;
  const checkPassed = checkOutcome === "success" || checkOutcome === "critical_success";
  const mayObtain = !!locationGraph && !!locState && !attackIntent && !mythosCast && !pureWalk && !actorDied && !actorBroke &&
    movement.kind !== "declined" && movement.kind !== "leaveMap" && (!checkOutcome || checkPassed);
  const offered = mayObtain ? obtainableNow(locationGraph!, locState!, actorNode, clueCtxAt(actorNode), actionText, checkPassed) : [];
  const obtainableDirective = !locationGraph ? null : offered.length
    ? `CAN CHANGE HANDS THIS TURN (GM-internal — never hint that these exist or how to get them):\n${offered
        .map((o) => `- [${o.clue.id}] ${o.clue.name} — ${o.from ? `held by ${o.from}; ` : ""}obtained by: ${o.how}`).join("\n")}\n` +
      `If ${resolvedActor.name}'s action this turn amounts to one of these, in whatever words (「把那張舊卡遞給婆婆」 is showing her the card), narrate them actually receiving it and put its [id] in "obtained". If it does not, nobody hands it over or holds it out, and "obtained" is []. No other scenario item can be received this turn.`
    : `NOTHING FURTHER CAN CHANGE HANDS THIS TURN${evidenceAwardedThisTurn.length ? " beyond the ITEMS AWARDED above" : ""}: do not narrate anyone giving ${resolvedActor.name} a scenario item, or them finding one. If they try, show in the scene why it does not happen yet. "obtained" is [].`;

  const input: GMAIInput = {
    scenarioTitle: scenario?.title ?? "Unknown Scenario",
    scenarioBackground: scenario?.background ?? null,
    scenarioObjective: scenario?.objective ?? null,
    scenarioRules: scenario?.rules ?? null,
    scenarioLanguage: scenario?.language ?? null,
    scenarioGMContext: gmContext,
    characters: partyForAI,
    storySummary,
    storyLedger: updatedLedger,
    storyLogSoFar,
    npcStates: npcStatesForPrompt,
    objectiveDirective,
    locationDirective: locationDirective ? locationDirective + (peopleNote ? `\n${peopleNote}` : "") + startBeatNote + gatherNote : locationDirective,
    positionDirective: stayedPutNote(resolvedActor.name, placeLabel(actorNode), travelDirective, actionText),
    npcExitDirective: exitPermit && npcExitDirective(exitPermit),
    inventoryDirective: buildInventoryBlock(inventory),
    pursuitDirective: chaseLines.length
      ? `PURSUIT (authoritative — narrate it):\n${chaseLines.map((l) => `- ${l}`).join("\n")}`
      : null,
    npcActionDirective: [
      ...(authorizedCalm ? [`SERVER CONFIRMED CALM: ${npcDisplayName(authorizedCalm.slice(4), npcRoster)} has ceased hostility. Narrate this outcome.`] : []),
      ...(npcActionLines.length
        ? [`NPC ACTIONS THIS TURN — MANDATORY NARRATION BEATS. The system already rolled these hostile-NPC attacks and ALREADY APPLIED THE HP LOSS; the players have seen the damage lines on screen. You MUST narrate every one of them as it happened. Omitting one produces a scene where a player silently loses HP for no reason they can read. Do NOT invent different outcomes, extra attacks, or attacks that were not listed:\n${npcActionLines.map((l) => `- ${l}`).join("\n")}`]
        : []),
    ].join("\n\n") || null,
    sceneReactionDirective,
    npcKnowledgeDirective,
    actorLastScene,
    mythosDirective,
    itemsAwardedDirective: evidenceAwardedThisTurn.length
      ? `ITEMS AWARDED THIS TURN (the system already granted these to the party as a result of this action — the character now physically has them; you MUST work each pickup naturally into your narration, describing them noticing/finding/taking the item. Do NOT omit any, and do NOT invent items that are not listed):\n${evidenceAwardedThisTurn
          .map((e) => `- ${e.name}`)
          .join("\n")}`
      : null,
    obtainableDirective,
    currentRound: room.current_round,
    // Split party → the prompt asks for "choices": [], so the validator must
    // not reject the response for having 0 instead of 3.
    expectChoices: !nextIsElsewhere,
    actingCharacterName: resolvedActor?.name ?? "Unknown",
    nextCharacterName: nextActor?.name ?? "Unknown",
    playerAction: actionText,
    resolution: roll
      ? {
          requiresCheck: roll.requires_check,
          statUsed: roll.stat_used,
          target: roll.target,
          d100: roll.d100_roll,
          outcome: roll.outcome,
          consequenceSummary: roll.consequence_summary,
          hpChange: roll.hp_change,
          sanChange: roll.san_change,
          actorDied,
          actorBroke,
          sanCheck: roll.san_check
            ? {
                severityLabel: roll.san_check.severity_label,
                pow: roll.san_check.pow,
                roll: roll.san_check.roll,
                success: roll.san_check.success,
                sanLoss: roll.san_check.san_loss,
                fxTag: horrorFxTag(roll.san_check.severity),
              }
            : null,
          attack: attack
            ? {
                attackerName: resolvedActor?.name ?? "Unknown",
                targetName: attack.target_name,
                isNpc: attack.is_npc,
                skillLabel: attack.skill_label,
                hit: attack.hit,
                crit: attack.crit,
                fumble: attack.fumble,
                selfDamage: attackSelfDmg,
                dodged: attack.dodged,
                damage: attack.damage,
                targetDied: attack.target_died ?? false,
              }
            : null,
          firstAid: firstAidResult,
          socialImmune: immuneName ? { targetName: immuneName } : null,
        }
      : null,
  };

  // === SCENE-LOCKED CHOICES (split party) ===
  // When the next actor stands in a DIFFERENT location, their 3 choices are
  // generated by a SEPARATE micro-call whose entire context is THEIR scene —
  // the narrating GM never writes them. Isolation is the only airtight fix for
  // scene-bleed: the GM kept naming objects from its own narration (香爐, 供桌)
  // that exist in no structured data, so no text filter could catch them.
  // Launched here so it runs IN PARALLEL with the narration call (the actor's
  // turn cannot change the next actor's scene) — no added latency.
  // (nextIsElsewhere is declared above, alongside nextActorNode, because the
  // GM input needs it to set expectChoices.)
  /** The map as the NEXT actor will find it: a way out that opens with the new
   *  round belongs on their buttons now. A copy — the real state changes at the
   *  handoff. */
  const mapForNext = (state: LocationState): LocationState => {
    if (!locationGraph) return state;
    const next: LocationState = { ...state, status: { ...state.status } };
    evaluateUnlocks(locationGraph, next, nextRound, objProgress);
    return next;
  };
  let sceneChoicesPromise: Promise<string[]> | null = null;
  if (nextIsElsewhere && locationGraph && locState && nextActorNode && nextActor) {
    const nextNodeDef = locationGraph.nodes.find((n) => n.id === nextActorNode);
    const nextRegion = nextNodeDef?.container
      ? locationGraph.containers.find((c) => c.id === nextNodeDef.container)
      : null;
    const npcsHere = npcsPresentAt(locationGraph, locState, room.current_round, objProgress, nextActorNode, npcRoster, npcStateNow)
      .filter((ref) => !isNpcDead(ref, npcRoster, npcStateNow))
      .map((ref) => npcDisplayName(ref, npcRoster));
    const nextLabel = (n: LocationNode) => locationLabel(n, locationGraph, locState, nextActorNode);
    const openExits = computeExits(locationGraph, mapForNext(locState), nextActorNode).open;
    const exitsOpen = openExits.map(nextLabel);
    const exitsUnvisited = partitionExitsByNovelty(openExits, locState).fresh.map(nextLabel);
    const nextFacts = updatedLedger
      .filter((e) => e.node === nextActorNode)
      .slice(-4)
      .map((e) => `[T${e.turn}] ${e.character}: ${e.fact}`);
    // The next actor's own last action, and the GM narration that answered it —
    // the strongest "what is going on in THEIR scene right now" signal. Ledger
    // facts alone ("取得證物X") are too terse to write story-aware choices from.
    const nameOf = (l: any) => (Array.isArray(l.characters) ? l.characters[0]?.name : l.characters?.name);
    let lastAction: string | null = null;
    let lastNarration: string | null = null;
    for (let i = narrativeLogs.length - 1; i >= 0; i--) {
      const l: any = narrativeLogs[i];
      if (l.entry_type === "action" && nameOf(l) === nextActor.name) {
        lastAction = l.content ?? null;
        const reply = narrativeLogs.slice(i + 1).find((x: any) => x.entry_type === "gm_response");
        lastNarration = (reply as any)?.content?.slice(0, 700) ?? null;
        break;
      }
    }
    sceneChoicesPromise = generateSceneChoices({
      characterName: nextActor.name,
      nodeName: nextNodeDef ? nextLabel(nextNodeDef) : nextActorNode,
      regionName: nextRegion?.name ?? null,
      nodeDesc: nextNodeDef?.desc ?? null,
      npcsHere,
      exitsOpen,
      exitsUnvisited,
      sceneFacts: nextFacts,
      lastAction,
      lastNarration,
      skillTags: PLAYER_SKILL_LIST.map((s) => s.zh),
    }).catch((e) => {
      console.error("[scene-choices] generation failed:", e?.message ?? e);
      return [] as string[];
    });
  }

  // === STREAMING RESPONSE ===
  // Narration is streamed to the client token-by-token as the AI generates it
  // (the slow part of a turn); every OTHER piece of logic below — injury,
  // items, npc_calmed, objectives, endings — is UNCHANGED from the
  // non-streaming version, it just runs after the stream finishes instead of
  // after a single blocking await. NDJSON over a plain streamed fetch body
  // (one JSON object per line) rather than SSE, since the client already does
  // a normal POST with fetch() and doesn't need EventSource's GET-only reconnect
  // machinery.
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // A player who closes the page must not break the turn for the others.
      let listening = true;
      function send(obj: any) {
        if (!listening) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n")); }
        catch (err) {
          listening = false;
          console.warn(`[gm/respond] room=${roomId} the player left mid-turn; finishing it anyway:`, err instanceof Error ? err.message : err);
        }
      }
      function finish() { try { controller.close(); } catch { listening = false; /* already closed by the player leaving */ } }
  try {
    // === PRELUDE (variant B) — show the mechanics BEFORE the narration ===
    // Every mechanical row this turn (the action + its dice, 📍 travel, 📦
    // items, SAN media, unlock notices) is already persisted at this point.
    // Stream them now so the player sees the move + 檢定 first, then watches
    // the GM narration arrive as the payoff — instead of prose first and the
    // mechanics popping in at the end. The client renders these immediately
    // (deduped by id against the final fetchAll).
    if (turnStartedAt) {
      const { data: preludeRows } = await supabase
        .from("story_logs")
        .select("id, entry_type, content, character_id, player_id, created_at, roll_result, media_url, characters(name)")
        .eq("room_id", roomId)
        .gte("created_at", turnStartedAt)
        .order("created_at", { ascending: true });
      if (preludeRows && preludeRows.length) {
        send({ type: "prelude", rows: preludeRows });
        // Include only this turn's authored text actually sent in the prelude.
        for (const media of turnMedia) {
          if (preludeRows.some(row => row.entry_type === "location_media" && row.content === media.text)) {
            input.locationDirective += `\nTEXT JUST SHOWN TO PLAYER (${media.label}) — stay consistent with these details: ${media.text}`;
          }
        }
      }
    }

    const gmResponse = await generateGMResponseStreaming(input, (deltaText) => {
      send({ type: "delta", text: deltaText });
    });

    // No story, no turn: put everything back and let the player send it again.
    if (gmResponse.isFallback) throw new Error("the GM gave no narration");

    // Consume only markers included in this successful scene narration.
    if (locState?.pending_beats) locState.pending_beats = locState.pending_beats.filter(p => p.node !== actorNode);

    // === HAND-OVERS === The narration gave them something: into the bag it goes,
    // if the server agrees it could be had. Before the buttons and the goals are
    // worked out, because both look at what the party holds.
    const exitLedger: LedgerEntry[] = [];
    const gmAcquired = gmResponse.items?.acquired ?? [];
    const awardedBefore = evidenceAwardedThisTurn.length;
    if (locationGraph && locState) {
      const official = (name: string) => locationGraph.nodes.flatMap((n) => n.evidence).some((e) => norm(e.name) === norm(name));
      // Reported in the wrong field: by its full name, or as the thing somebody
      // here was holding (「黑色會員卡」 for 店長的主會員卡).
      const misfiled = gmAcquired.flatMap((a) => {
        const hits = offered.filter((o) => norm(o.clue.name) === norm(a.name) ||
          (o.from && clueWays(o.clue.how).some((w) => w.kind === "ask" && namesObject(a.name, w.object))));
        return hits.length === 1 ? [hits[0].clue.id] : [];
      });
      const reported = [...(gmResponse.obtained ?? []), ...misfiled];
      const { accepted, refused } = acceptObtained(reported, offered, locState, actionText, checkPassed);
      for (const ev of accepted) awardClue(ev, exitLedger);
      const impossible = gmAcquired.map((a) => a.name).filter((n) => official(n) && !evidenceAwardedThisTurn.some((e) => norm(e.name) === norm(n)));
      if (accepted.length) console.info(`[items:obtained] room=${roomId} round=${room.current_round} node=${actorNode} given=${JSON.stringify(accepted.map((e) => e.id))}`);
      if (refused.length || impossible.length)
        console.warn(`[items:obtained] room=${roomId} round=${room.current_round} node=${actorNode} refused=${JSON.stringify(refused)} narrated_but_impossible=${JSON.stringify(impossible)}`);
    }

    // === VISIBLE OBJECTS === The prompt asks the GM to show every clue object
    // that is in plain sight; this makes it true when the GM forgets. Runs before
    // the choices are checked, because a button may only name what was shown.
    if (locationGraph && locState && !gmResponse.isFallback) {
      const actorStanding = resolvedActor.hp > 0 && resolvedActor.san > 0 && !actorDied && !actorBroke;
      if (npcActionLines.length === 0 && actorStanding) {
        const missed = describeMissedSights(
          locationGraph, locState, actorNode, room.current_round, gmResponse.narration, npcRoster,
          npcsPresentAt(locationGraph, locState, room.current_round, objProgress, actorNode, npcRoster, npcStateNow),
        );
        if (missed) {
          console.info(`[sights] room=${roomId} round=${room.current_round} node=${actorNode} GM left out visible objects; added: ${missed}`);
          gmResponse.narration = `${gmResponse.narration.trimEnd()}\n\n${missed}`;
          send({ type: "delta", text: `\n\n${missed}` });
        }
      } else {
        // Mid-attack is no moment for scenery: only record what was shown.
        markCluesShown(locationGraph, locState, actorNode, gmResponse.narration);
      }
    }

    // === NPC EXITS === The story showed them go, so they are gone before the
    // next player acts: not on the buttons, not to be spoken to, not to be hit.
    const leftNow = new Set<string>();
    if (exitInput && exitPermit && !gmResponse.isFallback) {
      const { left, refused, returned } = settleNpcExits(gmResponse.npc_exits ?? [], exitPermit, exitInput);
      for (const l of left) {
        leftNow.add(l.key);
        mapEvent(`🚶 ${l.name} 離開了。`);
        exitLedger.push({ turn: turnLabel, type: "event", character: l.name, fact: "離開了這裡。", node: actorNode ?? undefined });
      }
      if (left.length) {
        const names = left.flatMap((l) => l.name.length >= 3 ? [l.name, l.name.slice(1)] : [l.name]);
        if (!nextIsElsewhere) gmResponse.choices = gmResponse.choices.filter((c) => !names.some((n) => c.includes(n)));
        console.info(`[npc:exit] room=${roomId} round=${room.current_round} node=${actorNode} left=${JSON.stringify(left.map((l) => `${l.name}→${l.at ?? "away"}`))}`);
      }
      if (returned.length)
        console.info(`[npc:exit] room=${roomId} round=${room.current_round} went out and came back=${JSON.stringify(returned)}`);
      const unreported = suspectedExits(gmResponse.narration, exitPermit, left).filter((n) => !returned.includes(n));
      if (refused.length || unreported.length)
        console.warn(`[npc:exit] room=${roomId} round=${room.current_round} refused=${JSON.stringify(refused)} unreported=${JSON.stringify(unreported)}`);
    }

    // Enforce the suggested-action rules in CODE (strip character names, clamp
    // length, drop choices naming locked/hidden/unreachable places, backfill
    // zh-TW defaults). Validate against the next actor's own node.
    {
      const choicesNode = nextActorNode ?? actorNode;
      // Everything the players have been told lately. An option may only name a
      // clue's object once the story has shown it.
      const shownText = [gmResponse.narration, ...narrativeLogs.slice(-16).filter((l: any) => l.entry_type === "gm_response").map((l: any) => l.content ?? "")].join("\n");
      // SPLIT-PARTY CHOICES — scene isolation. When the next actor stands in a
      // DIFFERENT location, their 3 choices come from the parallel micro-call
      // that ONLY ever saw their scene (sceneChoicesPromise) — the narrating GM
      // never writes them, so it structurally CANNOT leak this scene into them.
      // The output is still validated/normalized against the next actor's node,
      // and composeSceneChoices remains the deterministic floor.
      if (nextIsElsewhere && locationGraph && locState && nextActorNode) {
        // It ran in parallel with the (much slower) narration call, so it is
        // almost certainly settled; the 5s race just means a hung provider can
        // never stall the turn — we fall back to composed choices instead.
        const isolated = sceneChoicesPromise
          ? await Promise.race([
              sceneChoicesPromise,
              // 5s was too tight to be a safety net: generateSceneChoices makes
              // up to TWO sequential attempts, and callAI may itself retry once
              // with reasoning off — so a call that was going to SUCCEED could
              // still lose the race and be thrown away for the generic
              // fallback. This only ever needs to outlast the narration stream
              // it runs beside, so give it real room; the guarantee we actually
              // want is "a hung provider cannot stall the turn forever".
              new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 20000)),
            ])
          : [];
        const sceneFallbacks = composeSceneChoices(
          locationGraph, locState, nextActorNode, room.current_round, objProgress, npcRoster,
          (ref) => !isNpcDead(ref, npcRoster, npcStateNow),
          6,
          npcStateNow,
        );
        const sanitizedIso = sanitizeChoicesWithMeta(
          isolated,
          partyForAI.map((c) => c.name),
          locationGraph,
          locState,
          nextActorNode,
          unshownClueObjects(locationGraph, locState, nextActorNode, shownText, clueCtxAt(nextActorNode)),
          sceneFallbacks,
        );
        if (sanitizedIso.kept > 0) {
          gmResponse.choices = sanitizedIso.choices;
          if (sanitizedIso.kept < CHOICE_COUNT) {
            console.warn(
              `[choices:reject] split-party ${nextActor?.name ?? "next actor"} @ ${nextActorNode}: ` +
              `kept ${sanitizedIso.kept}/${CHOICE_COUNT}, backfilled ${CHOICE_COUNT - sanitizedIso.kept}. ` +
              `Dropped: ${summarizeRejections(sanitizedIso.rejected)}. ` +
              `Raw: ${JSON.stringify(sanitizedIso.rejected.map((r) => r.choice))}`
            );
          }
        } else {
          gmResponse.choices = sceneFallbacks.slice(0, CHOICE_COUNT);
          // Say WHY: an empty `isolated` means the AI call itself failed (see
          // the [scene-choices] callAI error just above in the log); a non-empty
          // one means every suggestion was rejected by validation. Without this
          // distinction a frozen choice list looks identical in both cases.
          console.warn(
            `[scene-choices] composed fallback used for ${nextActor?.name ?? "next actor"} at ${nextActorNode}. ` +
            (isolated.length === 0
              ? "Cause: the isolated AI call returned nothing (check the [scene-choices] callAI error above)."
              : `Cause: all ${isolated.length} suggestion(s) failed validation ` +
                `(${summarizeRejections(sanitizedIso.rejected)}): ${JSON.stringify(isolated)}`)
          );
        }
      } else {
        const sanitizedSame = sanitizeChoicesWithMeta(
          gmResponse.choices,
          partyForAI.map((c) => c.name),
          locationGraph,
          locState,
          choicesNode,
          locationGraph && locState ? unshownClueObjects(locationGraph, locState, choicesNode, shownText, clueCtxAt(choicesNode)) : undefined,
          choicesNode && locationGraph && locState
            ? composeSceneChoices(
                locationGraph, locState, choicesNode, room.current_round, objProgress, npcRoster,
                (ref) => !isNpcDead(ref, npcRoster, npcStateNow),
                6,
                npcStateNow,
              )
            : [],
        );
        gmResponse.choices = sanitizedSame.choices;
        // Backfill used to happen silently here: `kept` was computed and
        // thrown away, so a turn where every suggestion was rejected looked
        // exactly like a healthy one in the logs.
        if (sanitizedSame.kept < CHOICE_COUNT) {
          console.warn(
            `[choices:reject] same-node ${nextActor?.name ?? "next actor"} @ ${choicesNode ?? "(no graph)"}: ` +
            `kept ${sanitizedSame.kept}/${CHOICE_COUNT}, backfilled ${CHOICE_COUNT - sanitizedSame.kept}. ` +
            `Dropped: ${summarizeRejections(sanitizedSame.rejected) || "(none — the GM returned too few)"}. ` +
            `Raw: ${JSON.stringify(sanitizedSame.rejected.map((r) => r.choice))}`
          );
        }
      }
    }

    // Horror text effect: the server decided this turn needs one (SAN check
    // fired); make sure the saved narration carries it, and log compliance so
    // "we never see the effects" is answerable from Vercel logs.
    if (!gmResponse.isFallback) {
      const required = roll?.san_check ? horrorFxTag(roll.san_check.severity) : null;
      const fx = ensureHorrorFx(gmResponse.narration, required, roll?.san_check?.trigger_text ?? null);
      if (required || fx.emitted.length) {
        console.info(
          `[fx] room=${roomId} round=${room.current_round} horror=${roll?.san_check?.severity ?? "none"} ` +
          `required=${required ?? "-"} gm_emitted=${JSON.stringify(fx.emitted)} ` +
          `safety_net=${fx.added ? `wrapped "${roll?.san_check?.trigger_text}"` : required && !fx.emitted.length ? "trigger word not in narration" : "not needed"}`
        );
      }
      gmResponse.narration = fx.text;
    }

    await admin.from("story_logs").insert({
      room_id: roomId,
      round_number: room.current_round,
      entry_type: "gm_response",
      content: gmResponse.narration,
    }).throwOnError();

    const finalKnown = sceneIdentities(true);
    if (gmResponse.npc_calmed && !corroboratesCalm(gmResponse.npc_calmed, authorizedCalm, finalKnown))
      console.info("[npc:calm] ignored unconfirmed proposal");
    const injuryLedgerEntries: LedgerEntry[] = [...exitLedger];
    const permitted = validateInjuryProposal(gmResponse.injury, injuryPermit, actorNode, finalKnown, combatSettled);
    if (permitted && gmResponse.injury) {
      injuryPermit = permitted.permit;
      combatSettled.add(permitted.target);
      const injury = gmResponse.injury;
      const severity = permitted.severity;
      const dmg = withDice(dice, () => rollInjuryDamage(severity));

      if (permitted.target.startsWith("NPC:")) {
        const npcStates = { ...npcStateNow };
        const stateKey = permitted.target.slice(4);
        let npc = npcStateEntry(stateKey, npcRoster, npcStates);
        if (!npc) {
          const maxHp = resolveNpc(stateKey, scenarioNpcs)?.hp ?? 10;
          npc = { hp: maxHp, max_hp: maxHp, alive: true };
        }
        if (npc.alive) {
          npc = { ...npc, hp: Math.max(0, npc.hp - dmg.amount) };
          if (npc.hp <= 0) npc.alive = false;
          putNpcState(npcStates, stateKey, npc);
          await admin.from("rooms").update({ npc_states: npcStates }).eq("id", roomId).throwOnError();
          npcStateNow = npcStates; // keep in-memory state current for endings eval

          await admin.from("story_logs").insert({
            room_id: roomId,
            round_number: room.current_round,
            entry_type: "system",
            content: npc.alive
              ? `💢 ${injury.target} 受到${dmg.label}傷害（−${dmg.amount} HP，${npcWound(npc.hp, npc.max_hp)}）`
              : `☠ ${injury.target} 傷重不治，已死亡。`,
          }).throwOnError();
          injuryLedgerEntries.push({
            turn: turnLabel, type: npc.alive ? "event" : "death", character: injury.target,
            fact: npc.alive ? `受到攻擊（${dmg.label}，${injury.reason ?? ""}）` : `傷重死亡（${injury.reason ?? ""}）`,
          });
        }
      } else {
        const targetChar = sortedByDex.find(c => c.id === permitted.target.slice(3));
        if (targetChar && targetChar.hp > 0) {
          const newHp = Math.max(0, targetChar.hp - dmg.amount);
          await admin.from("characters").update({ hp: newHp }).eq("id", targetChar.id).throwOnError();
          targetChar.hp = newHp; // keep in sync for the all-dead check below

          await admin.from("story_logs").insert({
            room_id: roomId,
            round_number: room.current_round,
            entry_type: "system",
            content: newHp > 0
              ? `💢 ${injury.target} 受到${dmg.label}傷害（−${dmg.amount} HP，剩餘 ${newHp}）`
              : `☠ ${injury.target} 傷重倒下。`,
          }).throwOnError();
          injuryLedgerEntries.push({
            turn: turnLabel, type: newHp <= 0 ? "death" : "event", character: injury.target,
            fact: newHp <= 0 ? `傷重倒下陣亡（${injury.reason ?? ""}）` : `受到攻擊（${dmg.label}，${injury.reason ?? ""}），HP −${dmg.amount}`,
          });
        }
      }
    }

    // Re-advance if post-narration injury just downed the pre-selected nextActor
    // while at least one investigator remains alive/sane (Finding 1).
    const anyAlive = sortedByDex.some((c: any) => c.hp > 0 && c.san > 0);
    if (anyAlive && nextActor && (nextActor.hp <= 0 || nextActor.san <= 0)) {
      const prevNextNode = locationGraph && locState ? positionOf(locState, nextActor.id, locationGraph) : null;
      ({ nextActor, nextPlayerId, nextRound } = pickNextTurn(sortedByDex, currentIndex, room.current_round, user.id));
      console.info(`[turn:skip-downed] injury downed prior nextActor; advancing turn to ${nextActor?.name} (round ${nextRound})`);
      // Re-bind choices to the new survivor's node (zero AI calls — deterministic fallback if in a different room)
      const newNextNode = locationGraph && locState && nextActor ? positionOf(locState, nextActor.id, locationGraph) : null;
      const newFallbacks = newNextNode && locationGraph && locState
        ? composeSceneChoices(
            locationGraph, locState, newNextNode, room.current_round, objProgress, npcRoster,
            (ref) => !isNpcDead(ref, npcRoster, npcStateNow),
            6,
            npcStateNow,
          )
        : [];
      gmResponse.choices = (newNextNode !== prevNextNode && newFallbacks.length > 0)
        ? newFallbacks.slice(0, CHOICE_COUNT)
        : sanitizeChoicesWithMeta(
            gmResponse.choices,
            partyForAI.map((c) => c.name),
            locationGraph,
            locState,
            newNextNode,
            locationGraph && locState ? unshownClueObjects(locationGraph, locState, newNextNode, gmResponse.narration, clueCtxAt(newNextNode)) : undefined,
            newFallbacks,
          ).choices;
    }

    // === ESCAPE OPTION === An enemy in the room and a way out: always offer it.
    // Server-written, because the sanitizer discards every movement the GM
    // suggests (移動 has its own button) — including 「往湖邊跑」 when something is
    // killing the player.
    const escapeNode = locationGraph && locState && nextActor ? positionOf(locState, nextActor.id, locationGraph) : null;
    if (locationGraph && locState && escapeNode && gmResponse.choices.length) {
      const enemyHere = npcsPresentAt(locationGraph, locState, room.current_round, objProgress, escapeNode, npcRoster, npcStateNow)
        .some((ref) => !isNpcDead(ref, npcRoster, npcStateNow) &&
          isNpcHostile(npcStateEntry(ref, npcRoster, npcStateNow), coerceDisposition((resolveNpc(ref, scenarioNpcs) as any)?.disposition)));
      const { fresh, seen } = partitionExitsByNovelty(computeExits(locationGraph, mapForNext(locState), escapeNode).open, locState);
      const way = fresh[0] ?? seen[0];
      if (enemyHere && way) {
        gmResponse.choices = [`逃往${label(way)}`, ...gmResponse.choices].slice(0, CHOICE_COUNT);
      }
    }

    // A button that simply DOES a clue's 取得方式 never rolls, so it must not wear
    // a skill tag — the UI prints 「偵查 10」 beside it and the player reads a 10%
    // chance that does not exist.
    if (locationGraph && locState && nextActor) {
      const at = positionOf(locState, nextActor.id, locationGraph);
      gmResponse.choices = gmResponse.choices.map((choice) => {
        const body = choice.replace(/^\s*[\[【][^\]】]*[\]】]\s*/, "");
        return body !== choice && checkKindOf(body, null) !== "other" && classifyMovement(body, locationGraph, locState, at).kind === "local" &&
          performedClues(body, locationGraph, locState!, at, clueCtxAt(at)).length > 0 ? body : choice;
      });
    }

    // A shot the server would refuse must not be a button.
    if (!holdsFirearm(inventory) && gmResponse.choices.some((c) => opensFire(c) || /[\[【]射擊[\]】]/.test(c))) {
      const at = locationGraph && locState && nextActor ? positionOf(locState, nextActor.id, locationGraph) : null;
      const spare = at && locationGraph && locState
        ? composeSceneChoices(locationGraph, locState, at, room.current_round, objProgress, npcRoster,
            (ref) => !isNpcDead(ref, npcRoster, npcStateNow), 9, npcStateNow)
        : ["[聆聽] 貼著牆聽動靜", "[潛行] 貼著暗處挪動", "[偵查] 翻找角落的雜物"];
      const keep = gmResponse.choices.filter((c) => !opensFire(c) && !/[\[【]射擊[\]】]/.test(c));
      gmResponse.choices = [...keep, ...spare.filter((s) => !keep.includes(s))].slice(0, CHOICE_COUNT);
    }

    // Asking is free (lib/game/talk.ts), so a plain question wears no skill either.
    gmResponse.choices = gmResponse.choices.map(untagQuestion);

    // === MEMORY UPDATE ===
    // Append AI-emitted memory items to the ledger (player-visible facts only).
    const aiMemoryEntries: LedgerEntry[] = (gmResponse.memory ?? [])
      .filter((m) => typeof m === "string" && m.trim().length > 0)
      .slice(0, 2)
      .map((fact) => ({ turn: turnLabel, type: "event", character: actorName, fact: fact.trim() }));

    // Injuries and GM memory facts are scene-local too — tag with the actor's
    // node so returning to this room recalls them (scene memory).
    if (actorNode) {
      for (const e of [...injuryLedgerEntries, ...aiMemoryEntries]) {
        if (!e.node) e.node = actorNode;
      }
    }
    const finalLedger = [...updatedLedger, ...injuryLedgerEntries, ...aiMemoryEntries];
    const recordedLocationCount = locationLedgerEntries.length;

    // === INVENTORY UPDATE (party-wide soft layer) ===
    // 1) Bridge any 證物 awarded this turn into the bag (carries evidence_id).
    // 2) Apply the GM's narrated acquire/consume events. Context-only — this
    //    never gates progression, so a stray item is harmless.
    const gmItems = gmResponse.items ?? null;
    const evidenceNames = new Set(locationGraph?.nodes.flatMap(n => n.evidence.map(e => norm(e.name))));
    const deniedSearch = movement.kind === "declined" || movement.kind === "leaveMap";
    const acquired = !deniedSearch && Array.isArray(gmItems?.acquired)
      ? gmItems.acquired.filter(a => !evidenceNames.has(norm(a.name)))
        // The same thing under another name, already awarded this turn.
        .filter(a => !evidenceAwardedThisTurn.some(e => nameWords(e.name).some(w => a.name.includes(w)))).slice(0, 5)
      : [];
    const consumed = Array.isArray(gmItems?.consumed)
      ? gmItems!.consumed.filter((c): c is string => typeof c === "string" && c.trim().length > 0).slice(0, 5)
      : [];
    const carriedNames = inventory.map((it) => it.name);
    const judgeFacts = (graph: LocationGraph, state: LocationState, asked: Objective[]) => {
      const placeName = (id: string | null | undefined) => {
        const node = graph.nodes.find((n) => n.id === id);
        const region = node?.container ? graph.containers.find((c) => c.id === node.container) : null;
        return node ? `${region ? `${region.name} › ` : ""}${node.name}` : null;
      };
      const evidence = graph.nodes.flatMap((n) => n.evidence);
      const cast = npcRoster.map((n) => {
        const ref = n.id || n.name;
        const at = resolveNpcPresence(graph, state, room.current_round, objProgress, ref, npcRoster, npcStateNow);
        return { name: n.name, dead: isNpcDead(ref, npcRoster, npcStateNow), here: (at.kind === "at" && at.node === actorNode) || leftNow.has(npcStateKey(ref, npcRoster)), loose: at.kind === "unanchored" };
      });
      return buildJudgeFacts({
        actor: actorName,
        positions: sortedByDex.map((c: any) => ({ name: c.name, place: placeName(c.id === resolvedActor?.id ? actorNode : state.positions[c.id]) })),
        npcsHere: cast.filter((n) => n.here && !n.dead).map((n) => n.name),
        npcsElsewhere: cast.filter((n) => !n.here && !n.loose && !n.dead).map((n) => n.name),
        npcsDead: cast.filter((n) => n.dead).map((n) => n.name),
        evidenceFound: evidence.filter((e) => state.evidence_found.includes(e.id)).map((e) => e.name),
        evidenceMissing: evidence.filter((e) => !state.evidence_found.includes(e.id)).map((e) => e.name),
        carried: carriedNames,
      }, asked);
    };
    const invResult = applyItemEvents(inventory, acquired, consumed, room.current_round);
    const inventoryChanged =
      invResult.added.length > 0 || invResult.removed.length > 0 || evidenceAwardedThisTurn.length > awardedBefore;
    inventory = invResult.next;
    if (inventoryChanged) {
      await admin.from("rooms").update({ inventory }).eq("id", roomId).throwOnError();
      for (const it of invResult.added) {
        await admin.from("story_logs").insert({
          room_id: roomId,
          round_number: room.current_round,
          entry_type: "system",
          content: `📦 取得物品：${it.name}`,
        }).throwOnError();
      }
      for (const name of invResult.removed) {
        await admin.from("story_logs").insert({
          room_id: roomId,
          round_number: room.current_round,
          entry_type: "system",
          content: `📦 用掉物品：${name}`,
        }).throwOnError();
      }
    }

    // Refresh the rolling summary at every round boundary (cheap call, infrequent).
    // The summary absorbs the FULL ledger into 2-sentence prose, so once it has
    // refreshed we prune the STORED ledger down to a recent tail. This keeps both
    // the DB row and the per-turn prompt bounded no matter how long the game runs
    // (older facts survive in the summary), which is the main lever on DeepSeek
    // cache-miss cost — an unbounded ledger is re-sent uncached every single turn.
    const LEDGER_STORE_LIMIT = 50;
    let finalSummary = storySummary;
    if (!gmResponse.isFallback && nextRound !== room.current_round) {
      finalSummary = await raceWithTimeout<string | null>(
        refreshStorySummary(
          storySummary,
          finalLedger,
          storyLogSoFar,
          scenario?.title ?? "the adventure",
          scenario?.language ?? null,
        ).catch((err) => {
          console.error(`[summarize] refreshStorySummary failed for room=${roomId}:`, err);
          return storySummary;
        }),
        10_000,
        storySummary,
        `refreshStorySummary(room=${roomId})`,
      );
    }


    // === ENDING DETECTION ===
    // Check 1: all party members dead → forced failure ending (pure code).
    const allDead = sortedByDex.every((c: any) => c.hp <= 0 || c.san <= 0);

    const isZh = scenario?.language === "zh-TW" || scenario?.language === "zh-CN";
    const tpdTitle = isZh ? "全員陣亡" : "Total Party Defeat";
    const tpdSummary = isZh
      ? "所有人都已倒下。黑暗取得了最終的勝利，冒險就此以失敗告終。"
      : "The entire party has fallen. The darkness claims its victory and the adventure ends in defeat.";

    type EndingShape = { triggered: boolean; type: any; title: string | null; summary: string | null };
    let ending: EndingShape = { triggered: false, type: null, title: null, summary: null };
    const actingName = resolvedActor?.name ?? "Unknown";

    const scenarioEndings = coerceEndings(scenario?.endings);
    // Everyone still standing: an ending that depends on reaching a place waits
    // until all of them are there.
    const livingIds: string[] = sortedByDex.filter((c: any) => c.hp > 0 && c.san > 0).map((c: any) => c.id);
    let waitingAt: string | null = null;

    if (allDead) {
      ending = { triggered: true, type: "failure", title: tpdTitle, summary: tpdSummary };
    }

    // === OBJECTIVE TRACKER ===
    // Objectives are a TRACKER, not a game-ender. We track which ones the party
    // has completed (by their STABLE id), and the ending system below is what
    // actually decides when/how the story ends — via objective:<id> conditions.
    //
    // Creator-defined structured objectives are used directly (deterministic,
    // stable ids). Only a legacy scenario with no structured/free-text
    // objectives but free-text ending_conditions falls back to AI decomposition.
    let sharedObjectives: Objective[] = cachedObjectives;
    let sharedProgress: ObjectiveProgress =
      room.objective_progress && typeof room.objective_progress === "object"
        ? { ...(room.objective_progress as ObjectiveProgress) }
        : {};

    let objectiveJudgeDeferred = false;

    if (!allDead && (objectiveDefs.length > 0 || scenario?.ending_conditions)) {
      if (sharedObjectives.length === 0) {
        sharedObjectives =
          objectiveDefs.length > 0
            ? withoutGoalRules(objectiveDefs)
            : await decomposeObjectives(scenario.ending_conditions, scenario?.language ?? null);
        if (sharedObjectives.length > 0) {
          await admin.from("rooms").update({ objectives: sharedObjectives }).eq("id", roomId).throwOnError();
        }
      }

      if (sharedObjectives.length > 0) {
        let pendingTurnsSupported = Object.prototype.hasOwnProperty.call(room, "pending_objective_turns");
        let pendingTurns: PendingObjectiveTurn[] = [];
        if (!pendingTurnsSupported) {
          logMissingPendingObjectiveTurnsColOnce();
        } else {
          pendingTurns = coercePendingObjectiveTurns((room as Record<string, unknown>).pending_objective_turns);
          try {
            const { data: freshPendingRow, error: pendingReadErr } = await admin
              .from("rooms")
              .select("pending_objective_turns")
              .eq("id", roomId)
              .maybeSingle();
            if (pendingReadErr) {
              if (isMissingPendingTurnsColumnError(pendingReadErr)) {
                pendingTurnsSupported = false;
                pendingTurns = [];
                logMissingPendingObjectiveTurnsColOnce(pendingReadErr.message);
              } else {
                console.error(
                  `[objectives:pending] could not refresh pending_objective_turns for room=${roomId}; using request-start snapshot:`,
                  pendingReadErr.message
                );
              }
            } else if (freshPendingRow && Object.prototype.hasOwnProperty.call(freshPendingRow, "pending_objective_turns")) {
              pendingTurns = coercePendingObjectiveTurns((freshPendingRow as Record<string, unknown>).pending_objective_turns);
            }
          } catch (err) {
            console.error(
              `[objectives:pending] unexpected error reading pending_objective_turns for room=${roomId}:`,
              err instanceof Error ? err.message : err
            );
          }
        }

        // 1. The server completes what it can decide by itself.
        const ruled = withGoalRules(sharedObjectives, objectiveDefs);
        // A turn saved before the scenario had rules only counts for objectives without any.
        if (hasGoalRules) {
          const free = ruled.filter((o) => goalJudge(o) === "ai").map((o) => o.id);
          pendingTurns = pendingTurns.map((t) => (t.open ? t : { ...t, open: free }));
        }
        const settledFirst = settleGoals(ruled, sharedProgress, goalContext());
        const known: ObjectiveProgress = { ...sharedProgress };
        for (const id of settledFirst) known[id] = { done: true, round: room.current_round, character: actingName };
        // 2. The judge only sees objectives whose conditions hold, now or on an
        //    earlier turn it still has to judge.
        const openNow = judgeableGoals(ruled, known, goalContext()).map((o) => o.id);
        const asked = incompleteObjectives(sharedObjectives, known)
          .filter((o) => openNow.includes(o.id) || pendingTurns.some((t) => t.open?.includes(o.id)));
        // Investigation summaries quote the player's request, not a verified discovery.
        const deterministicTurnFacts = [...newLedgerEntries.filter(e => e.type !== "clue"), ...attackLedgerEntries, ...locationLedgerEntries]
          .map((e) => e.fact)
          .filter(Boolean);
        const failedActionRoll =
          !!roll?.requires_check && (roll.outcome === "failure" || roll.outcome === "critical_failure");
        const verdict = gmResponse.isFallback
          ? { completed: [] as string[], notes: {} as Record<string, string>, judged: false }
          : await checkObjectiveProgress(
              asked,
              storyLogSoFar,
              actionText,
              actingName,
              gmResponse.narration,
              sharedProgress,
              pendingTurns,
              {
                ...(hasGoalRules ? { open: openNow } : {}),
                ...(locationGraph && locState ? { facts: judgeFacts(locationGraph, locState, asked) } : {}),
              }
            );
        if (!gmResponse.isFallback && verdict.judged === false && asked.length > 0) {
          objectiveJudgeDeferred = true;
        }
        // Note: completions recovered from `pendingTurns` are stamped with the
        // current turn's `actingName` and `room.current_round` rather than the
        // original unjudged turn's actor/round. Intentional: the judge returns
        // a flat list of completed ids across current + pending turns, and
        // objective completion is team-wide.
        // 3. What the judge completed may satisfy another server-decided one.
        for (const id of verdict.completed) known[id] = { done: true, round: room.current_round, character: actingName };
        const settled = [...settledFirst, ...settleGoals(ruled, known, goalContext())];
        if (hasGoalRules) {
          const held = incompleteObjectives(sharedObjectives, known).filter((o) => !asked.some((a) => a.id === o.id)).map((o) => o.id);
          console.info(`[objectives:rules] room=${roomId} round=${room.current_round} server_completed=${JSON.stringify(settled)} held_back=${JSON.stringify(held)}`);
        }
        const applied = applyVerdict(sharedObjectives, sharedProgress,
          { ...verdict, completed: [...settled, ...verdict.completed] }, actingName, room.current_round);
        if (applied.changed) {
          sharedProgress = applied.progress;
          const { data: mergedProgress, error: mergeErr } = await admin.rpc("merge_objective_progress", {
            p_room_id: roomId,
            p_patch: applied.patch,
          });
          if (mergeErr) {
            const msg = (mergeErr.message ?? "").toLowerCase();
            const isMissingRpc =
              mergeErr.code === "42883" ||
              mergeErr.code === "PGRST202" ||
              msg.includes("schema cache") ||
              msg.includes("does not exist") ||
              msg.includes("could not find the function");
            console.error(
              isMissingRpc
                ? `[objectives:merge] merge_objective_progress RPC not found (run supabase/migrations/add_objective_progress_merge.sql manually) — falling back to whole-column update: ${mergeErr.message}`
                : `[objectives:merge] merge_objective_progress RPC failed (code=${mergeErr.code ?? "unknown"}) — falling back to whole-column update: ${mergeErr.message}`
            );
            await admin.from("rooms").update({ objective_progress: sharedProgress }).eq("id", roomId).throwOnError();
          } else if (mergedProgress && typeof mergedProgress === "object" && !Array.isArray(mergedProgress)) {
            sharedProgress = mergedProgress as ObjectiveProgress;
          } else {
            console.error(
              `[objectives:merge] merge_objective_progress returned unexpected value for room=${roomId} — falling back to whole-column update:`,
              mergedProgress
            );
            await admin.from("rooms").update({ objective_progress: sharedProgress }).eq("id", roomId).throwOnError();
          }
        }

        if (pendingTurnsSupported) {
          if (verdict.judged === false) {
            const skipFallbackAppend = gmResponse.isFallback && (failedActionRoll || deterministicTurnFacts.length === 0);
            const nextPending = skipFallbackAppend
              ? pendingTurns
              : appendPendingObjectiveTurn(pendingTurns, {
                  round: room.current_round,
                  actor: actingName,
                  action: gmResponse.isFallback ? "系統結算" : actionText,
                  narration: gmResponse.isFallback
                    ? `（系統已確認事實：${deterministicTurnFacts.join("；")}）`
                    : gmResponse.narration,
                  ...(hasGoalRules ? { open: openNow } : {}),
                });
            try {
              const { error: pendingWriteErr } = await admin
                .from("rooms")
                .update({ pending_objective_turns: nextPending })
                .eq("id", roomId);
              if (pendingWriteErr) {
                if (isMissingPendingTurnsColumnError(pendingWriteErr)) {
                  logMissingPendingObjectiveTurnsColOnce(pendingWriteErr.message);
                } else {
                  console.error(
                    `[objectives:pending] failed to persist pending_objective_turns for room=${roomId}:`,
                    pendingWriteErr.message
                  );
                }
              }
            } catch (err) {
              console.error(
                `[objectives:pending] unexpected error persisting pending_objective_turns for room=${roomId}:`,
                err instanceof Error ? err.message : err
              );
            }
          } else if (pendingTurns.length > 0) {
            try {
              const { error: pendingClearErr } = await admin
                .from("rooms")
                .update({ pending_objective_turns: [] })
                .eq("id", roomId);
              if (pendingClearErr) {
                if (isMissingPendingTurnsColumnError(pendingClearErr)) {
                  logMissingPendingObjectiveTurnsColOnce(pendingClearErr.message);
                } else {
                  console.error(
                    `[objectives:pending] failed to clear pending_objective_turns for room=${roomId}:`,
                    pendingClearErr.message
                  );
                }
              }
            } catch (err) {
              console.error(
                `[objectives:pending] unexpected error clearing pending_objective_turns for room=${roomId}:`,
                err instanceof Error ? err.message : err
              );
            }
          }
        }
        // No player-visible "✓ 目標達成" line: objective wording is GM-internal
        // (CLAUDE.md: never leak objective checklists to players). Completion
        // shows up only through the fiction and the endings it unlocks; the
        // judge already logs the verdict for observability.
      }
    }

    // === ENDING SYSTEM — the SOLE authority over how the story ends ===
    // Every scenario is evaluated through the structured ending system. When a
    // creator defines no victory ending, we synthesise a default one from the
    // required objectives ("all key objectives done → victory") so the story can
    // still reach a satisfying close. Creator endings always win over it.
    const movedLate = refreshMap(room.current_round, sharedProgress, "late");
    finalLedger.push(...locationLedgerEntries.slice(recordedLocationCount));

    if (!ending.triggered && !allDead) {
      const hasCreatorVictory = scenarioEndings.some(
        (e) => e.type === "victory" && e.condition.length > 0
      );
      const ruledObjectives = withGoalRules(sharedObjectives, objectiveDefs);
      const requiredObjIds = defaultVictoryIds(ruledObjectives);
      const defaultVictory: ScenarioEnding | null =
        !hasCreatorVictory && requiredObjIds.length > 0
          ? {
              id: "_default_victory",
              name: isZh ? "任務完成" : "Mission Complete",
              type: "victory",
              condition: [requiredObjIds.map((id) => `objective:${id}`)],
              description: isZh
                ? "隊伍達成了所有關鍵目標，冒險圓滿落幕。請依實際劇情描述每位角色的結局與這趟旅程的意義。"
                : "The party accomplished every key objective and the adventure reaches a satisfying close. Describe each character's fate based on what actually happened.",
              priority: -100,
            }
          : null;

      const effectiveEndings = defaultVictory
        ? [...scenarioEndings, defaultVictory].sort((a, b) => b.priority - a.priority)
        : scenarioEndings;

      if (effectiveEndings.length > 0) {
        const verdictProgress = endingProgress(ruledObjectives, sharedProgress as Record<string, { done?: boolean }>, goalContext());
        const firedEnding = evaluateEndings(
          effectiveEndings,
          locState,
          locationGraph,
          npcStateNow as Record<string, { alive: boolean }>,
          verdictProgress,
          room.current_round,
          npcRoster,
          livingIds,
          // A round is over once everybody has had it — and once the judge has
          // said what the last action achieved (it gets one more turn to catch up).
          nextRound !== room.current_round && !objectiveJudgeDeferred,
        );
        waitingAt = firedEnding || !locState ? null : endingWaitingAt(
          effectiveEndings, locState, locationGraph,
          npcStateNow as Record<string, { alive: boolean }>,
          verdictProgress, room.current_round, npcRoster, livingIds,
        );
        if (firedEnding) {
          const endingFallback = {
            title: firedEnding.name,
            summary: isZh
              ? `${firedEnding.description || "冒險就此落幕。"}`
              : `${firedEnding.description || "The adventure comes to a close."}`,
          };
          const narration = await raceWithTimeout(
            generateEndingNarration(
              firedEnding,
              scenario?.title ?? "the adventure",
              finalLedger,
              storyLogSoFar,
              scenario?.language ?? null,
            ).catch((err) => {
              console.error(`[ending] generateEndingNarration failed for room=${roomId}:`, err);
              return endingFallback;
            }),
            10_000,
            endingFallback,
            `generateEndingNarration(room=${roomId})`,
          );
          ending = { triggered: true, type: firedEnding.type, title: narration.title, summary: narration.summary };
        }
      }
    }

    // Turn limit defeat — evaluated AFTER objectives and endings so a winning
    // action on the final allowed round succeeds. A failed judge gets one
    // catch-up turn, even when several players remain in the extra round.
    const deferFinalTurnLimit =
      objectiveJudgeDeferred &&
      !!scenario?.failure_turn_limit &&
      room.current_round <= scenario.failure_turn_limit;
    if (
      !ending.triggered &&
      !deferFinalTurnLimit &&
      scenario?.failure_turn_limit &&
      nextRound > scenario.failure_turn_limit
    ) {
      const isZhTL = scenario?.language === "zh-TW" || scenario?.language === "zh-CN";
      ending = {
        triggered: true,
        type: "failure",
        title: isZhTL ? "回合上限已達" : "Turn Limit Reached",
        summary: isZhTL
          ? `冒險已達回合上限（第 ${scenario.failure_turn_limit} 回合結束仍未達成結局），以失敗告終。`
          : `The adventure reached its turn limit (end of round ${scenario.failure_turn_limit}) and ends in defeat.`,
      };
    }

    const preWrapRows = mapRows.splice(0);
    const beforeWrapFacts = locationLedgerEntries.length;
    if (!ending.triggered && nextRound !== room.current_round) refreshMap(nextRound, sharedProgress, "wrap");
    // Somebody is out, others are not. Said when it happens and once a round.
    if (!ending.triggered && waitingAt && (nextRound !== room.current_round || travelDirective?.kind === "arrived")) {
      const missing = sortedByDex
        .filter((c: any) => livingIds.includes(c.id) && positionOf(locState!, c.id, locationGraph!) !== waitingAt)
        .map((c: any) => c.name);
      if (missing.length) mapEvent(`⏳ 「${placeLabel(waitingAt)}」還在等 ${missing.join("、")}。`, nextRound);
    }
    finalLedger.push(...locationLedgerEntries.slice(beforeWrapFacts));
    const ledgerToStore = nextRound !== room.current_round ? finalLedger.slice(-LEDGER_STORE_LIMIT) : finalLedger;
    const finalState = {
      story_ledger: ledgerToStore,
      ...(finalSummary !== storySummary ? { story_summary: finalSummary } : {}),
      ...(locState ? { location_state: locState } : {}),
      // An event after the narration can move an NPC that has no placement.
      ...(movedLate ? { npc_states: npcStateNow } : {}),
    };

    if (ending.triggered) {
      // Mark room as completed with ending metadata and release turn ownership + lock
      const complete = admin.from("rooms").update({
        ...finalState,
        status: "completed",
        ending_type: ending.type,
        ending_title: ending.title,
        ending_summary: ending.summary,
        // Kept objectives get their final verdict only now, with the story over.
        ...(objectiveDefs.some((o) => goalJudge(o) === "keep")
          ? { objective_progress: endingProgress(objectiveDefs, sharedProgress, goalContext()) } : {}),
        current_turn_player_id: null,
        current_choices: [],
        current_choices_for_player_id: null,
        ...(turnLockAcquired ? { turn_lock_until: null } : {}),
      }).eq("id", roomId).eq("current_round", room.current_round).eq("current_turn_player_id", user.id);
      if (turnLockAcquired) complete.eq("turn_lock_until", leaseIso);
      const { error: endUpdateErr } = await complete.select("id").single();
      if (endUpdateErr) {
        throw endUpdateErr;
      }
      handedOver = true;
      turnLockAcquired = false;
      if (preWrapRows.length) await admin.from("story_logs").insert(preWrapRows).throwOnError();
      await publishMapRows();
      await admin.from("story_logs").insert({ room_id: roomId, round_number: room.current_round, entry_type: "system",
        content: `⚑ 冒險結束 — ${ending.title ?? "冒險完結"}` }).throwOnError();

      send({
        type: "done",
        response: gmResponse.narration,
        gameEnded: true,
        ending: {
          type: ending.type,
          title: ending.title,
          summary: ending.summary,
        },
      });
      finish();
      return;
    }

    // No ending triggered — log round transition (if wrapped) and perform one
    // atomic turn handoff + lock release after all mutations have settled.

    const handoff = admin.from("rooms").update({
      ...finalState,
      current_turn_player_id: nextPlayerId,
      current_round: nextRound,
      current_choices: gmResponse.choices,
      // clues_shown is only known after the narration.
      ...(locationGraph && locState ? { location_state: locState } : {}),
      current_choices_for_player_id: nextPlayerId,
      ...(turnLockAcquired ? { turn_lock_until: null } : {}),
    }).eq("id", roomId).eq("current_round", room.current_round).eq("current_turn_player_id", user.id);
    if (turnLockAcquired) handoff.eq("turn_lock_until", leaseIso);
    const { error: handoffErr } = await handoff.select("id").single();
    if (handoffErr) {
      throw handoffErr;
    }
    handedOver = true;
    turnLockAcquired = false;
    if (preWrapRows.length) await admin.from("story_logs").insert(preWrapRows).throwOnError();
    if (nextRound !== room.current_round) {
      await admin.from("story_logs").insert({ room_id: roomId, round_number: nextRound, entry_type: "system",
        content: `── 第 ${nextRound} 回合 ──` }).throwOnError();
    }
    await publishMapRows();

    send({
      type: "done",
      response: gmResponse.narration,
      choices: gmResponse.choices,
      choicesForPlayerId: nextPlayerId,
      gameEnded: false,
    });
    finish();
  } catch (err: any) {
    console.error(`[gm/respond] turn stream failed for room=${roomId}:`, err);
    const undone = await undoTurn();
    send(undone ? { type: "error", retry: true, error: TURN_UNDONE } : { type: "error", error: "回合結算失敗，請重新整理房間。" });
    finish();
  }
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
