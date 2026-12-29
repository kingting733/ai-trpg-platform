// Where NPCs go when the story sends them away — and the checks that every NPC
// has one place to be in the first place.
//
// The GM may write that somebody leaves, but it does not decide who CAN leave:
// before the narration the server issues a permit (who may go, and where to),
// the GM reports who went, and settleNpcExits records only what the permit
// covers. Without this the prose showed an NPC walking out while the server
// still had them in the room: next turn they could be hit there, and hit back.
//
// A departure is never permanent. The NPC goes back to the creator's schedule
// after a while, so nobody the story still needs can be talked off the map.
import {
  computeExits, isNpcDead, placementRowInForce, positionOf, resolveNpcPresence,
  type LocationGraph, type LocationNode, type LocationState, type NpcAnchorLike,
} from "@/lib/game/locations";
import { npcDisplayName, npcStateKey, type NpcRef } from "@/lib/game/npc";

/** Back this many rounds after leaving for nowhere in particular: gone for the
 *  rest of the round and one full round. */
export const AWAY_ROUNDS = 2;
/** Back this many rounds after walking to a place on the map: long enough for
 *  the party to follow and talk there. */
export const VISIT_ROUNDS = 4;

type Progress = Record<string, { done?: boolean } | undefined>;

export interface NpcExitPermit {
  /** NPCs who may leave this scene this turn. */
  mayLeave: { key: string; name: string }[];
  /** NPCs standing here who must stay. */
  mustStay: string[];
  /** Places a leaving NPC may be sent to. Anything else counts as "away". */
  places: { id: string; name: string }[];
}

export interface NpcExitInput {
  graph: LocationGraph;
  state: LocationState;
  round: number;
  progress: Progress;
  roster: NpcRef[];
  npcStates: Record<string, NpcAnchorLike>;
  actorNode: string | null;
  /** Living investigators, for the rule that nobody is walked into their room. */
  players: readonly { id: string }[];
  /** Keys of NPCs who fought, were calmed or have an event of their own this turn. */
  busy: ReadonlySet<string>;
  isHostile: (key: string) => boolean;
  label: (node: LocationNode) => string;
}

export function npcExitPermit(i: NpcExitInput): NpcExitPermit {
  const mayLeave: NpcExitPermit["mayLeave"] = [];
  const mustStay: string[] = [];
  if (!i.actorNode) return { mayLeave, mustStay, places: [] };
  for (const npc of i.roster) {
    const key = npcStateKey(npc.id ?? npc.name, i.roster);
    if (isNpcDead(key, i.roster, i.npcStates)) continue;
    const at = resolveNpcPresence(i.graph, i.state, i.round, i.progress, key, i.roster, i.npcStates);
    const here = at.kind === "at" && at.node === i.actorNode;
    // An NPC with no place of their own may be in this scene; the server cannot tell.
    if (!here && at.kind !== "unanchored") continue;
    if (i.busy.has(key) || i.isHostile(key) || i.state.npc_chases[key]?.to) {
      if (here) mustStay.push(npc.name);
    } else mayLeave.push({ key, name: npc.name });
  }
  const taken = i.players.map((p) => positionOf(i.state, p.id, i.graph));
  const places = computeExits(i.graph, i.state, i.actorNode).open
    .filter((n) => n.id !== i.actorNode && !taken.includes(n.id))
    .map((n) => ({ id: n.id, name: i.label(n) }));
  return { mayLeave, mustStay, places };
}

/** The permit as the GM reads it. Null when nobody here could leave or must stay. */
export function npcExitDirective(p: NpcExitPermit): string | null {
  if (!p.mayLeave.length && !p.mustStay.length) return null;
  return [
    `NPC EXITS (the system tracks where every NPC is, and only learns that one left from your "npc_exits" field):`,
    p.mayLeave.length ? `- MAY LEAVE this scene if the story calls for it: ${p.mayLeave.map((n) => n.name).join("、")}.` : "",
    p.mustStay.length ? `- MUST STAY this turn, never narrate them leaving: ${p.mustStay.join("、")}.` : "",
    p.mayLeave.length
      ? `- If your narration ends with one of them out of this scene (walked out, went to rest, was sent off, shut the door behind them), you MUST list them: {"npc":"<exact name>","at_end":"gone","to":"<place>"}. "to" is ${
          p.places.length ? `one of these, only when the story sends them to exactly that place: ${p.places.map((x) => x.name).join("、")}; in every other case (their own room, outside, an errand, unknown) ` : ""
        }"away".`
      : "",
    `- Going off on an errand IS leaving, even for a moment and even to another room of the same building (fetching tea, getting something from the car, answering the door): report it as "away". But if they are already back before your narration ends (left, fetched it, returned), they are here: write "at_end":"here". Someone still in the scene has NOT left: crossing the room, turning away, or stopping at the door is no exit. When nobody left, write "npc_exits":[].`,
    `- Do not send people off without a reason. Whoever you do not list is still here next turn and can be spoken to or struck.`,
  ].filter(Boolean).join("\n");
}

const plain = (s: string) => s.normalize("NFKC").replace(/[\s「」『』"“”]/g, "").toLowerCase();

/** Record the exits the GM reported, as far as the permit allows. Mutates
 *  state.npc_moves. A place the permit does not offer becomes "away": the story
 *  has already shown them go, and naming a closed place must not reveal it. */
export function settleNpcExits(
  reported: readonly { npc: string; at_end?: "gone" | "here"; to?: string | null }[],
  permit: NpcExitPermit,
  i: Pick<NpcExitInput, "graph" | "state" | "round" | "progress" | "roster">,
): { left: { key: string; name: string; at: string | null }[]; refused: string[]; returned: string[] } {
  const left: { key: string; name: string; at: string | null }[] = [];
  const refused: string[] = [];
  const returned: string[] = [];
  for (const r of reported) {
    const key = npcStateKey(r.npc.trim(), i.roster);
    const who = permit.mayLeave.find((n) => n.key === key);
    if (!who) { refused.push(r.npc); continue; }
    if (left.some((l) => l.key === key)) continue;
    // Went out and came back within the same narration: never left the scene.
    if (r.at_end === "here") { returned.push(who.name); continue; }
    const to = plain(r.to ?? "");
    const match = to ? permit.places.filter((p) => plain(p.name) === to) : [];
    const at = match.length === 1 ? match[0].id : null;
    i.state.npc_moves[key] = {
      at,
      row: placementRowInForce(i.graph, i.state, i.round, i.progress, key, i.roster),
      back: i.round + (at ? VISIT_ROUNDS : AWAY_ROUNDS),
    };
    left.push({ key, name: who.name, at });
  }
  return { left, refused, returned };
}

const EXIT_WORDS = /離開|離去|走出|退出|出去|告退|轉身走|走遠|遠去|關上門|帶上門|消失在/;

/** Names the narration seems to walk out although nobody reported it. For the
 *  log only: prose is never read as a decision. */
export function suspectedExits(narration: string, permit: NpcExitPermit, left: readonly { key: string }[]): string[] {
  const out = new Set<string>();
  for (const s of narration.replace(/「[^」]*」/g, "").split(/[。！？；\n]/)) {
    const at = s.search(EXIT_WORDS);
    if (at < 0) continue;
    // Whoever is named last before the exit is the one walking.
    const who = permit.mayLeave.map((n) => ({ n, i: s.lastIndexOf(n.name, at) })).filter((x) => x.i >= 0).sort((a, b) => b.i - a.i)[0]?.n;
    if (who && !left.some((l) => l.key === who.key)) out.add(who.name);
  }
  return Array.from(out);
}

/** Lines about people the last scene here showed, or who walked off, and who
 *  are not here now — plus whoever has just come back. */
export function npcComingsAndGoings(
  i: Pick<NpcExitInput, "graph" | "state" | "round" | "progress" | "roster" | "npcStates" | "actorNode">,
  lastSceneHere: string,
): string | null {
  const gone: string[] = [];
  const back: string[] = [];
  for (const npc of i.roster) {
    const key = npcStateKey(npc.id ?? npc.name, i.roster);
    if (isNpcDead(key, i.roster, i.npcStates)) continue;
    const at = resolveNpcPresence(i.graph, i.state, i.round, i.progress, key, i.roster, i.npcStates);
    if (at.kind === "unanchored") continue;
    const here = at.kind === "at" && at.node === i.actorNode;
    const move = i.state.npc_moves[key];
    if (here && move?.back === i.round && move.at !== i.actorNode) back.push(npc.name);
    if (!here && ((move?.back ?? 0) > i.round || lastSceneHere.includes(npc.name))) gone.push(npc.name);
  }
  const lines: string[] = [];
  if (gone.length) lines.push(`NOT HERE NOW: ${gone.join("、")}. If an earlier scene showed them in this place, they have left since. They can be talked about, never seen, heard or touched here.`);
  if (back.length) lines.push(`BACK HERE THIS ROUND: ${back.join("、")}. If the recent turns do not show the return yet, show it in one short sentence.`);
  return lines.length ? lines.join("\n") : null;
}

// ── Authoring checks ──────────────────────────────────────────────────────────

/** NPCs that two rows put in two places at all times. The engine follows the
 *  last row, so the NPC never is where the first one says. */
export function placementConflicts(graph: LocationGraph, roster: NpcRef[]): string[] {
  const always = new Map<string, string[]>();
  for (const p of graph.npc_placements) {
    if (p.when.length) continue;
    const key = npcStateKey(p.npc, roster);
    const at = always.get(key) ?? [];
    if (!at.includes(p.at)) always.set(key, [...at, p.at]);
  }
  const place = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id;
  return Array.from(always.entries())
    .filter(([, at]) => at.length > 1)
    .map(([key, at]) => `NPC「${npcDisplayName(key, roster)}」同時固定在${at.map((id) => `「${place(id)}」`).join("和")}。一個人只能在一個地方，請替後面的位置加上條件（例如到過某地之後）。`);
}

/** NPCs the map never places and no event ever brings in. */
export function unplacedNpcs(graph: LocationGraph, roster: NpcRef[]): string[] {
  const known = new Set([...graph.npc_placements, ...graph.npc_encounters].map((r) => npcStateKey(r.npc, roster)));
  return roster
    .filter((n) => n.name && !known.has(npcStateKey(n.id ?? n.name, roster)))
    .map((n) => `NPC「${n.name}」沒有設定位置，系統不知道他在哪裡，會當成到處都找得到。請在「NPC 位置」替他選一個地點。`);
}
