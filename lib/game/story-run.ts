import {
  coerceLocationGraph, coerceLocationState, computeExits, enterLocation, evalUnlockConditions, isNpcDead,
  prepareLocationTurn, refreshLocationProgress, resolveNpcPresence,
  type LocationNode, type LocationState, type NpcEncounter,
} from "./locations";
import { coerceScenarioObjectives } from "./objectives-def";
import { endingProgress, goalLost, goalReady, judgeableGoals, settleGoals, type GoalContext } from "./objective-rules";
import { coerceEndings, evaluateEndings, type EndingType, type ScenarioEnding } from "./endings";
import { npcStateKey } from "./npc";
import { coerceDisposition, isNpcHostile, type NpcRuntimeState } from "./npc-combat";
import type { Entity, StoryIndex, Term } from "./story-relations";
import { goalText, ruleText, type Rule } from "./story-round";

// Every verdict below comes from the functions the live game calls. This file
// only orders them like one turn and puts the result into words.

type Progress = Record<string, { done?: boolean } | undefined>;
export type Player = { id: string; name: string; hp?: number; san?: number };
export type World = {
  state: LocationState;
  npcStates: Record<string, NpcRuntimeState>;
  progress: Progress;
  round: number;
  players: Player[];
  ended?: { name: string; type: EndingType; id?: string };
};
export type Note = { icon: "move" | "see" | "unlock" | "item" | "event" | "down" | "goal" | "round" | "ending" | "none"; text: string; why?: string };
export type Turn = { round: number; title: string; notes: Note[] };
export type Action =
  | { type: "move"; id: string } | { type: "find"; id: string } | { type: "look" }
  | { type: "down"; npc: string } | { type: "goal"; id: string } | { type: "round" };

export const PARTY = "party";
const graphOf = (index: StoryIndex) => index.graph!;
const roster = (index: StoryIndex) => index.draft.npcs ?? [];

/** Encounters the game keeps, matched to their draft rows. Incomplete rows are dropped. */
function liveEvents(index: StoryIndex) {
  const nodes = index.draft.nodes ?? [];
  const max = graphOf(index).npc_encounters.length;
  let next = 0;
  return index.events.map(event => {
    const kept = next < max && !!coerceLocationGraph({ nodes, npc_encounters: [event.row] })?.npc_encounters.length;
    return { event, row: kept ? next++ : -1 };
  });
}

/** Objectives the game keeps. An empty row, or one without an id, is never judged. */
function liveGoals(index: StoryIndex) {
  const ids = new Set(index.goals.map(g => g.id).filter(Boolean));
  return coerceScenarioObjectives(index.draft.objectives).filter(o => ids.has(o.id));
}
const goalContext = (index: StoryIndex, world: World): GoalContext => ({ state: world.state, graph: graphOf(index),
  npcStates: world.npcStates, round: world.round, roster: roster(index), node: world.state.current });

export const DEFAULT_VICTORY = "_default_victory";
/** Endings the game keeps, each with the draft row it came from. */
export function liveEndings(index: StoryIndex) {
  const raw = (index.draft.endings ?? []) as unknown[];
  const named = raw.filter(e => coerceEndings([e]).length);
  return coerceEndings(raw).map(ending => ({ ending, owner: index.finales[raw.indexOf(named.find((e, i) =>
    [coerceEndings([e])[0].id, "end_" + i].includes(ending.id) && coerceEndings([e])[0].name === ending.name))] as Entity | undefined }));
}
/** Same rule as the live turn: without an authored victory, all required goals win. */
export function effectiveEndings(index: StoryIndex): ScenarioEnding[] {
  const endings = coerceEndings(index.draft.endings);
  const goals = (index.draft.objectives ?? []).filter(o => o.text?.trim() && o.required !== false);
  if (index.victory || !index.winnable) return endings;
  return [...endings, { id: DEFAULT_VICTORY, name: "任務完成", type: "victory" as const, description: "",
    condition: [goals.map(o => "objective:" + o.id)], priority: -100 }].sort((a, b) => b.priority - a.priority);
}

/** Who reads a condition. Places and events know no deaths; only an ending sees a kept goal. */
export type Reader = "map" | "goal" | "ending";
const finalProgress = (index: StoryIndex, world: World) =>
  endingProgress(liveGoals(index), world.progress, goalContext(index, world)) as Record<string, { done?: boolean }>;

function holds(index: StoryIndex, world: World, raw: string, reader: Reader) {
  const { state, npcStates, progress, round } = world;
  if (reader === "map") return evalUnlockConditions([[raw]], state, graphOf(index), round, progress);
  const probe: ScenarioEnding = { id: "", name: "", type: "neutral", condition: [[raw]], description: "", priority: 0 };
  return !!evaluateEndings([probe], state, graphOf(index), npcStates,
    reader === "ending" ? finalProgress(index, world) : progress as Record<string, { done?: boolean }>, round, roster(index));
}

export type Check = { met: boolean; empty: boolean; groups: { met: boolean; terms: { term: Term; met: boolean }[] }[] };
export function checkRule(index: StoryIndex, world: World, rule: Rule | undefined, reader: Reader = "map"): Check {
  const groups = (rule?.groups ?? []).map(g => {
    const terms = g.map(term => ({ term, met: holds(index, world, term.raw, reader) }));
    return { terms, met: terms.every(t => t.met) };
  });
  return { groups, empty: !groups.length, met: groups.some(g => g.met) };
}
/** The group that made a rule true, in words. */
function because(index: StoryIndex, world: World, owner: Entity, reader: Reader = "map") {
  const rule = owner.rules[0];
  const at = checkRule(index, world, rule, reader).groups.findIndex(g => g.met);
  return at < 0 ? undefined : "因為" + ruleText({ groups: [rule.groups[at]] });
}

/** Where a character is. Without any set place, the story can bring them anywhere, as in the live game. */
export function whereIs(index: StoryIndex, world: World, npc: Entity) {
  const row = roster(index)[index.actors.indexOf(npc)];
  const at = resolveNpcPresence(graphOf(index), world.state, world.round, world.progress, row?.id || row?.name || "", roster(index), world.npcStates);
  return { node: at.kind === "at" ? at.node : null, anywhere: at.kind === "unanchored" };
}

const roomOf = (index: StoryIndex, id?: string | null) => index.playable[graphOf(index).nodes.findIndex(n => n.id === id)];
const quote = (name?: string) => "「" + (name ?? "未命名") + "」";

/** Rebuild a live room's saved rows. The saved state may predate the current map. */
export function liveWorld(index: StoryIndex, saved: { state: unknown; npcStates: unknown; progress: unknown; round: number; players: Player[] }): World {
  const fresh = !saved.state || !Object.keys(saved.state as object).length;
  const asRecord = <T,>(v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, T>;
  const progress = asRecord<{ done?: boolean }>(saved.progress);
  return {
    // Only a room that has not taken its first turn needs seeding. Never advance a saved one.
    state: fresh ? prepareLocationTurn(graphOf(index), {}, saved.players, saved.round, progress).state
      : coerceLocationState(saved.state, graphOf(index)),
    npcStates: asRecord<NpcRuntimeState>(saved.npcStates), progress, round: saved.round, players: saved.players,
  };
}

export function startRun(index: StoryIndex): { world: World; turn: Turn } {
  const players = [{ id: PARTY, name: "玩家" }];
  const { state, discovered, unlocked } = prepareLocationTurn(graphOf(index), {}, players, 1, {});
  const world: World = { state, npcStates: {}, progress: {}, round: 1, players };
  const notes: Note[] = [{ icon: "move", text: "玩家從" + quote(roomOf(index, state.current)?.name) + "開始" }];
  noteSeen(index, world, discovered, notes);
  noteUnlocked(index, world, unlocked, notes);
  return { world, turn: { round: 1, title: "故事開始", notes } };
}

const names = (index: StoryIndex, nodes: LocationNode[]) => nodes.map(n => quote(roomOf(index, n.id)?.name)).join("");
function noteSeen(index: StoryIndex, world: World, nodes: LocationNode[], notes: Note[]) {
  // A place that opens in the same turn is reported once, as unlocked.
  const shut = nodes.filter(n => world.state.status[n.id] !== "unlocked");
  if (shut.length) notes.push({ icon: "see", text: "發現了" + names(index, shut), why: "看得到，但還要解鎖才能進去" });
}
function noteUnlocked(index: StoryIndex, world: World, nodes: LocationNode[], notes: Note[]) {
  const reasons = new Map<string, LocationNode[]>();
  for (const n of nodes) {
    const why = because(index, world, roomOf(index, n.id)) ?? "";
    reasons.set(why, [...(reasons.get(why) ?? []), n]);
  }
  reasons.forEach((list, why) => notes.push({ icon: "unlock", text: names(index, list) + "解鎖了", why: why || undefined }));
}
function noteEvents(index: StoryIndex, world: World, fired: NpcEncounter[], notes: Note[]) {
  if (!fired.length) return;
  const all = graphOf(index).npc_encounters;
  const events = liveEvents(index);
  for (const e of fired) {
    const event = events.find(x => x.row === all.indexOf(e))?.event;
    if (!event) continue;
    const npc = event.outgoing[0]?.target;
    const dead = isNpcDead(e.npc, roster(index), world.npcStates);
    const here = roomOf(index, world.state.current)?.name;
    notes.push({ icon: "event", text: event.name + "發生了", why: because(index, world, event) });
    if (npc) notes.push({ icon: "event", text: dead ? quote(npc.name) + "已倒下，只會說出事件內容，不會現身" : quote(npc.name) + "來到" + quote(here) });
    if (!e.beat.trim()) notes.push({ icon: "none", text: "這則事件還沒寫內容，主持人不知道該演什麼" });
  }
}
function noteEnding(index: StoryIndex, world: World, notes: Note[]) {
  const { state, npcStates, round } = world;
  const hit = evaluateEndings(effectiveEndings(index), state, graphOf(index), npcStates, finalProgress(index, world), round, roster(index));
  if (!hit) return;
  world.ended = { name: hit.name, type: hit.type, id: hit.id };
  const owner = liveEndings(index).find(e => e.ending.id === hit.id && e.ending.name === hit.name)?.owner;
  notes.push({ icon: "ending", text: "故事結束：" + hit.name,
    why: owner ? because(index, world, owner, "ending") : "因為所有必要目標都完成了" });
}

/** Objectives the server completes by itself, then whatever they open. */
function settle(index: StoryIndex, world: World, notes: Note[]) {
  const ids = settleGoals(liveGoals(index), world.progress, goalContext(index, world));
  for (const id of ids) {
    world.progress[id] = { done: true };
    const goal = index.goals.find(g => g.id === id)!;
    notes.push({ icon: "goal", text: "目標「" + goal.name + "」自動完成", why: "因為" + goalText(goal) });
  }
  if (!ids.length) return;
  const { unlocked, encounters } = refreshLocationProgress(graphOf(index), world.state, world.round, world.progress, world.state.current,
    roster(index), "late", world.npcStates);
  noteUnlocked(index, world, unlocked, notes);
  noteEvents(index, world, encounters, notes);
}

/** One player turn, in the live order: act, unlock, events, then endings. */
export function act(index: StoryIndex, before: World, action: Action): { world: World; turn: Turn } | null {
  if (before.ended) return null;
  const graph = graphOf(index);
  const world: World = { ...before, state: JSON.parse(JSON.stringify(before.state)), npcStates: { ...before.npcStates }, progress: { ...before.progress } };
  const { state } = world;
  const notes: Note[] = [];
  let title = "", found: LocationNode[] = [];
  if (action.type === "round") {
    const limit = index.draft.roundLimit;
    const next = world.round + 1;
    if (limit && limit > 0 && next > limit) {
      world.ended = { name: "回合上限已達", type: "failure" };
      return { world, turn: { round: world.round, title: "第 " + world.round + " 回合結束",
        notes: [{ icon: "ending", text: "故事結束：回合上限已達", why: "第 " + limit + " 回合結束仍沒有達成結局" }] } };
    }
    world.round = next;
    // The live round change only unlocks places. Events wait for the next action.
    const { unlocked } = refreshLocationProgress(graph, state, next, world.progress, state.current, roster(index), "wrap", world.npcStates);
    noteUnlocked(index, world, unlocked, notes);
    return { world, turn: { round: next, title: "進入第 " + next + " 回合", notes } };
  }
  if (action.type === "move") {
    const node = computeExits(graph, state, state.current).open.find(n => n.id === action.id);
    if (!node) return null;
    const { firstVisit, discovered } = enterLocation(graph, state, PARTY, node, world.round, false);
    title = "前往" + quote(roomOf(index, node.id)?.name);
    if (firstVisit) notes.push({ icon: "move", text: "第一次到這裡" });
    found = discovered;
  } else if (action.type === "find") {
    const here = graph.nodes.find(n => n.id === state.current);
    if (!here?.evidence.some(e => e.id === action.id) || state.evidence_found.includes(action.id)) return null;
    state.evidence_found.push(action.id);
    title = "找到" + quote(index.evidence.find(e => e.id === action.id)?.name);
  } else if (action.type === "down") {
    // Keyed, so a run can be replayed after the draft changes.
    const at = index.actors.findIndex(a => a.key === action.npc);
    const row = roster(index)[at];
    if (!row || isNpcDead(row.id || row.name, roster(index), world.npcStates)) return null;
    // An edited draft may have moved this character since the step was taken.
    const place = whereIs(index, world, index.actors[at]);
    if (!place.anywhere && place.node !== state.current) return null;
    world.npcStates[npcStateKey(row.id || row.name, roster(index))] = { hp: 0, max_hp: 1, alive: false };
    title = quote(index.actors[at].name) + "倒下";
    for (const o of liveGoals(index)) if (goalLost(o, world.progress, goalContext(index, world)) && !goalLost(o, before.progress, goalContext(index, before)))
      notes.push({ icon: "none", text: "目標" + quote(index.goals.find(g => g.id === o.id)?.name) + "失敗了", why: "這個目標必須維持到最後" });
  } else if (action.type === "goal") {
    // The same test decides whether the live game even asks the AI.
    if (!judgeableGoals(liveGoals(index), world.progress, goalContext(index, world)).some(o => o.id === action.id)) return null;
    world.progress[action.id] = { done: true };
    title = "完成目標" + quote(index.goals.find(g => g.id === action.id)?.name);
  } else title = "留在這裡做別的事";

  // A goal is judged after the narration, so its events are queued for later.
  const { unlocked, encounters } = refreshLocationProgress(graph, state, world.round, world.progress, state.current,
    roster(index), action.type === "goal" ? "late" : "action", world.npcStates);
  noteSeen(index, world, found, notes);
  noteUnlocked(index, world, unlocked, notes);
  noteEvents(index, world, encounters, notes);
  settle(index, world, notes);
  noteEnding(index, world, notes);
  if (!notes.length) notes.push({ icon: "none", text: "沒有觸發任何規則" });
  return { world, turn: { round: world.round, title, notes } };
}

/** Replay from the start, so an edited draft is judged again. Steps that no longer apply are skipped. */
export function replay(index: StoryIndex, actions: Action[]) {
  const first = startRun(index);
  let world = first.world;
  const turns = [first.turn];
  const kept: Action[] = [];
  for (const action of actions) {
    const next = act(index, world, action);
    if (!next) continue;
    world = next.world;
    turns.push(next.turn);
    kept.push(action);
  }
  return { world, turns, kept };
}

export type Status = "open" | "seen" | "hidden";
/** Everything a judge needs on one screen. Contains spoilers: creators and admins only. */
export function readWorld(index: StoryIndex, world: World) {
  const graph = graphOf(index);
  const { state, round, progress, npcStates } = world;
  const people = index.actors.flatMap((npc, i) => {
    const row = roster(index)[i];
    const ref = row.id || row.name;
    if (!ref) return [];
    const at = whereIs(index, world, npc);
    const entry = npcStates[npcStateKey(ref, roster(index))];
    return [{ npc, dead: isNpcDead(ref, roster(index), npcStates), hp: entry?.hp, max: entry?.max_hp,
      hostile: isNpcHostile(entry, coerceDisposition((row as { disposition?: unknown }).disposition)),
      node: at.node, loose: at.anywhere }];
  });
  const exits = computeExits(graph, state, state.current);
  const listed = (nodes: LocationNode[], id: string) => nodes.some(n => n.id === id);
  const where = (p: Player) => state.positions[p.id] ?? state.current;
  const rooms = graph.nodes.map((node, i) => {
    const room = index.playable[i];
    const status: Status = state.status[node.id] === "unlocked" ? "open" : state.status[node.id] === "discovered" ? "seen" : "hidden";
    return { id: node.id, room, status, visited: state.visited.includes(node.id), reachable: listed(exits.open, node.id), blocked: listed(exits.locked, node.id),
      players: world.players.filter(p => where(p) === node.id), people: people.filter(p => p.node === node.id),
      items: node.evidence.map(e => ({ id: e.id, how: e.how, found: state.evidence_found.includes(e.id),
        name: room.inside.find(l => l.target?.kind === "evidence" && l.target.id === e.id)?.target?.name ?? e.name })),
      check: checkRule(index, world, room.rules[0]) };
  });
  const inside = (at: string) => state.current === at || graph.nodes.find(n => n.id === state.current)?.container === at;
  const events = liveEvents(index).map(({ event, row }) => {
    const check = checkRule(index, world, event.rules[0]);
    const enc = graph.npc_encounters[row];
    const armed = state.encounters_armed["enc:" + row];
    const left = enc?.delay ? enc.delay - (armed === undefined ? 0 : round - armed) : 0;
    const status = !enc || !enc.when.length ? "never" as const : state.encounters_fired.includes("enc:" + row) ? "done" as const : check.met ? "ready" as const : "waiting" as const;
    const gone = !!enc && isNpcDead(enc.npc, roster(index), npcStates);
    // The live game drops a dead character's event unless it has text to tell.
    if (gone && status !== "done" && status !== "never" && !enc.beat.trim())
      return { event, status: "never" as const, note: "角色已倒下，這則事件又沒寫內容，不會演出", check, at: undefined, beat: "" };
    const note = status === "never" ? "資料未填妥，不會發生" : status === "done" ? "已發生" : status === "waiting" ? "還沒達成條件" :
      left > 0 ? "條件已達成，再等 " + left + " 回合" : enc.at && !inside(enc.at) ? "條件已達成，等玩家到指定地點" : "下一次行動就會發生";
    return { event, status, note: note + (gone && status !== "done" && status !== "never" ? "（角色已倒下，不會現身）" : ""), beat: enc?.beat.trim() ?? "", check, at: enc?.at ? event.inside[0]?.target : undefined };
  });
  const live = liveGoals(index), context = goalContext(index, world);
  const askable = new Set(judgeableGoals(live, progress, context).map(o => o.id));
  const goals = index.goals.filter(g => g.id).map(goal => {
    const row = live.find(o => o.id === goal.id);
    // A kept goal is never done, only holding, not holding yet, or lost for good.
    const kept = !row || goal.judge !== "keep" ? undefined : goalLost(row, progress, context) ? "lost" as const : goalReady(row, progress, context) ? "holding" as const : "missing" as const;
    return { goal, kept, done: !kept && progress[goal.id]?.done === true, askable: askable.has(goal.id), check: checkRule(index, world, goal.rules[0], "goal"),
      place: goal.rules[0]?.place && row?.at ? { name: goal.rules[0].place.name, met: goalReady({ ...row, when: undefined }, progress, context) } : undefined,
      required: index.draft.objectives?.[index.goals.indexOf(goal)]?.required !== false };
  });
  const endings = index.finales.map(ending => ({ ending, check: checkRule(index, world, ending.rules[0], "ending") }));
  return { rooms, people, events, goals, endings, here: rooms.find(r => r.id === state.current) };
}
export type WorldView = ReturnType<typeof readWorld>;
