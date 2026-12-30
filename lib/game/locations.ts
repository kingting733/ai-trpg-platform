// Server-authoritative location unlock system.
//
// The SCENARIO defines a location graph (nodes + unlock conditions + NPC
// placement rules + triggered NPC encounters). The ROOM carries the live
// state. All state transitions happen in code — the AI GM is only TOLD the
// state and given narration directives; it never decides what is locked,
// unlocked, or who is present.

import { clueWays, nameWords, namesObject, playerWords, stripSpeech, wayScore, type ClueWay, type People } from "@/lib/game/clue-way";
import { type NpcRef, npcDisplayName, npcStateEntry, npcStateKey } from "@/lib/game/npc";

// ── Types ─────────────────────────────────────────────────────────────────────

export type LocationStatus = "hidden" | "discovered" | "unlocked";

/** One unlock term. Supported forms:
 *  - "visit:<nodeId>"        party has entered that node at least once
 *  - "item:<evidenceId>"     party has found that evidence
 *  - "count:<tag>:<n>"       party holds >= n evidence pieces carrying <tag>
 *  - "round:<n>"             current round >= n
 *  - "after:<nodeId>:<n>"    >= n rounds have passed since first entering node
 *  - "objective:<id>"        objectiveProgress[<id>].done is true
 */
export type UnlockTerm = string;

/** Minimal shape needed to evaluate objective:<id> terms — kept structural so
 *  this module doesn't depend on lib/ai/objectives.ts. */
export type ObjectiveProgressLike = Record<string, { done?: boolean } | undefined>;

export interface EvidenceDef {
  id: string;
  name: string;
  /** Tags used by count:<tag>:<n> conditions (e.g. "azhe_identity"). */
  tags: string[];
  /** How it can be obtained — matched against the player's action text. */
  how: string;
  /** Optional gate (same grammar as a node's unlock): until it holds the item
   *  cannot be obtained, whatever the player types — e.g. a card held by
   *  somebody still behind the glass. Absent/empty = obtainable from the start. */
  when?: UnlockTerm[][];
  /** Optional image revealed to the players the moment this evidence is awarded. */
  reveal_image?: string;
  /** Optional text revealed to the players the moment this evidence is awarded. */
  reveal_text?: string;
}

export interface LocationNode {
  id: string;
  name: string;
  /** GM-facing scene notes. */
  desc: string;
  initial: LocationStatus;
  /** Any-of groups of all-of terms: [[a,b],[c]] = (a AND b) OR c. */
  unlock: UnlockTerm[][];
  evidence: EvidenceDef[];
  /** GM beat for the party's FIRST entry. */
  on_enter: string;
  /** In-world flavour for why entry fails while locked. */
  locked_narration: string;
  /** Hint the GM may surface when the party is stuck here. */
  stuck_hint: string;
  /** Node ids that become "discovered" when the party first enters this node. */
  discovers: string[];
  /** Optional image revealed to the players on the party's FIRST entry here. */
  node_image?: string;
  /** Optional text revealed to the players on the party's FIRST entry here. */
  node_text?: string;
  /** v2: parent container id. Undefined = top-level place node. */
  container?: string;
  /** v2: editor canvas position (layout only — no gameplay meaning). */
  pos?: { x: number; y: number };
}

// ── v2 map-mode types (containers + edges) ────────────────────────────────────
// Design doc: docs/design/location-map-v2.md. Containers group place nodes into
// regions (1404室 holding 門口/客廳/神位…). They are NEVER standable — the
// party's `current` is always a place node. Edges define adjacency; all
// lock/visibility gating stays on NODE status (single gating authority).

/** "free" = v1 behavior: every unlocked node reachable from anywhere (legacy
 *  default). "edges" = map mode: movement follows edges/containers. */
export type TravelMode = "free" | "edges";

export interface ContainerDef {
  id: string;
  /** Creator/player-facing region name, e.g. 「1404室」. */
  name: string;
  /** Child place-node id the party lands on when entering this container. */
  entry: string;
  /** 此區域內地點可互相前往 — children are mutually adjacent without edges. */
  all_children_connected: boolean;
  /** Show still-locked children on the player map (as 🔒). */
  show_locked_children: boolean;
  /** Editor canvas position (layout only). */
  pos?: { x: number; y: number };
}

/** Adjacency between two place nodes and/or containers. A container endpoint
 *  resolves to that container's entry node at runtime. No conditions on edges
 *  in MVP — lock state lives on the destination node. */
export interface EdgeDef {
  from: string;
  to: string;
  /** true = 雙向路徑 (default), false = 單向路徑 (from → to only). */
  two_way: boolean;
}

/**
 * Where an NPC is at a given moment.
 * Rows are evaluated in order; the LAST row whose `when` is satisfied wins.
 * `when` empty = always satisfied (good as a baseline row).
 * This lets you express "老闆 is normally at shop, but after round 5 at dock":
 *   { npc:"老闆", at:"shop", when:[] }
 *   { npc:"老闆", at:"dock", when:[["round:5"]] }
 */
export interface NpcPlacement {
  /** NPC reference — the roster entry's stable id (legacy data may hold a name;
   *  both resolve via lib/game/npc.resolveNpc). */
  npc: string;
  at: string;
  when: UnlockTerm[][];
}

/**
 * A one-shot NPC encounter that fires when `when` first becomes true.
 * The server logs it once and instructs the GM via the `beat`.
 */
export interface NpcEncounter {
  npc: string;
  when: UnlockTerm[][];
  /** GM directive describing how the NPC arrives / what they want. */
  beat: string;
  /** Optional place gate: once `when` holds, wait until the party is AT this
   *  node (or inside this container) before firing. Without it the NPC
   *  "arrives regardless of location" the same turn the condition is met —
   *  fine for a phone call or a haunting, wrong for the mayor turning up in
   *  a sea cave the moment you pocket her journal. */
  at?: string;
  /** Optional delay: minimum rounds between `when` first holding and firing. */
  delay?: number;
}

export interface LocationGraph {
  /** 2 = container/edge-aware schema. Absent in raw legacy data; coercion
   *  always outputs 2. */
  version?: 2;
  /** Movement rules — see TravelMode. Legacy graphs coerce to "free". */
  travel_mode: TravelMode;
  containers: ContainerDef[];
  /** Place nodes — the only standable locations. */
  nodes: LocationNode[];
  edges: EdgeDef[];
  npc_placements: NpcPlacement[];
  npc_encounters: NpcEncounter[];
}

export interface LocationState {
  /** LEGACY MIRROR — kept in sync with the ACTING character's node after each
   *  move so old readers keep working. New code reads positionOf() instead. */
  current: string | null;
  /** Split-party v1: per-character positions, keyed by in-room characters.id.
   *  Characters absent from the map fall back to `current` (positionOf). */
  positions: Record<string, string>;
  status: Record<string, LocationStatus>;
  /** SHARED party knowledge: first visit BY ANYONE counts. */
  visited: string[];
  /** WHO has been to each node (nodeId → character ids). Endings that depend on
   *  reaching a place wait for the whole party — see partyGathered(). */
  visited_by: Record<string, string[]>;
  /** Round on which ANYONE first entered each node (for after: gates). */
  entered_round: Record<string, number>;
  evidence_found: string[];
  /** Consecutive turns with no travel/evidence/unlock progress (party-level). */
  stuck_counter: number;
  /** Keys of NpcEncounters already fired (format "enc:<index>"). */
  encounters_fired: string[];
  /** Round on which each encounter's `when` first held (for `delay`/`at`
   *  gates, which may fire later). Key format "enc:<index>". */
  encounters_armed: Record<string, number>;
  /** Where a fired encounter brought a PLACED NPC, keyed by npcStateKey.
   *  `row` = the placement row in force when it fired (-1 = none). The move
   *  holds until the creator's schedule moves on (another row becomes the
   *  last satisfied one) — see npcNodeFromRows. Without this the encounter
   *  only narrated the NPC into the scene while the placement kept them at
   *  their old node: gone again next turn, unattackable, and in split-party
   *  shown in two scenes at once.
   *  Also where the STORY sent an NPC (lib/game/npc-places.ts): then `back` is
   *  the round the schedule takes over again, and `at` null = off the map. */
  npc_moves: Record<string, { at: string | null; row: number; back?: number }>;
  /** Scene-bound references to authored beats that became due after narration. */
  pending_beats?: { node: string; beat: "entry" | number }[];
  /** Pursuits, keyed by npcStateKey. `to`/`due` = where a chasing NPC is
   *  heading and the round it gets there (null = not chasing right now);
   *  `used` = pursuits started so far, which is what ends a "once" chase. */
  npc_chases: Record<string, { to: string | null; due: number | null; used: number }>;
  /** Evidence ids whose OBJECT the story has physically shown at its own place
   *  (「湖邊有一張殘頁」). Only these may appear on a suggested action. */
  clues_shown: string[];
}

// ── Coercion / validation ─────────────────────────────────────────────────────

const STATUSES: LocationStatus[] = ["hidden", "discovered", "unlocked"];

/** Hard size caps applied during coercion. Anything beyond a cap is silently
 *  dropped by the slice — so the validator warns when a graph SITS AT a cap
 *  (the author may have lost content without any error). */
export const GRAPH_CAPS = {
  nodes: 40,
  containers: 12,
  edges: 120,
  npc_placements: 100,
  npc_encounters: 50,
  evidence_per_node: 20,
} as const;

function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(asStr).filter(Boolean) : [];
}

function coerceUnlock(v: unknown): UnlockTerm[][] {
  if (!Array.isArray(v)) return [];
  return v
    .map((g) => (Array.isArray(g) ? g.map(asStr).filter(Boolean) : typeof g === "string" && g.trim() ? [g.trim()] : []))
    .filter((g) => g.length > 0);
}

function coerceEvidence(v: unknown): EvidenceDef[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e) => e && typeof e === "object" && asStr((e as any).id))
    .map((e: any) => {
      const when = coerceUnlock(e.when);
      return {
        id: asStr(e.id),
        name: asStr(e.name) || asStr(e.id),
        tags: asStrArr(e.tags),
        how: asStr(e.how),
        ...(when.length ? { when } : {}),
        reveal_image: asStr(e.reveal_image) || undefined,
        reveal_text: asStr(e.reveal_text) || undefined,
      };
    })
    .slice(0, GRAPH_CAPS.evidence_per_node);
}

function coerceNpcPlacements(v: unknown): NpcPlacement[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((p) => p && typeof p === "object" && asStr((p as any).npc) && asStr((p as any).at))
    .map((p: any) => ({
      npc: asStr(p.npc),
      at: asStr(p.at),
      when: coerceUnlock(p.when),
    }))
    .slice(0, GRAPH_CAPS.npc_placements);
}

function coerceNpcEncounters(v: unknown): NpcEncounter[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e) => e && typeof e === "object" && asStr((e as any).npc) && Array.isArray((e as any).when) && (e as any).when.length > 0)
    .map((e: any) => {
      const enc: NpcEncounter = { npc: asStr(e.npc), when: coerceUnlock(e.when), beat: asStr(e.beat) };
      if (asStr(e.at)) enc.at = asStr(e.at);
      const d = Math.floor(Number(e.delay));
      if (Number.isFinite(d) && d > 0) enc.delay = d;
      return enc;
    })
    .slice(0, GRAPH_CAPS.npc_encounters);
}

function coercePos(v: any): { x: number; y: number } | undefined {
  if (v && typeof v === "object" && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))) {
    return { x: Number(v.x), y: Number(v.y) };
  }
  return undefined;
}

function coerceContainers(v: unknown): ContainerDef[] {
  if (!Array.isArray(v)) return [];
  const out = v
    .filter((c) => c && typeof c === "object" && asStr((c as any).id) && asStr((c as any).name))
    .map((c: any): ContainerDef => ({
      id: asStr(c.id),
      name: asStr(c.name),
      entry: asStr(c.entry),
      all_children_connected: c.all_children_connected !== false, // default ON
      show_locked_children: c.show_locked_children !== false,     // default ON
      pos: coercePos(c.pos),
    }))
    .slice(0, GRAPH_CAPS.containers);
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
}

function coerceEdges(v: unknown): EdgeDef[] {
  if (!Array.isArray(v)) return [];
  const out = v
    .filter((e) => e && typeof e === "object" && asStr((e as any).from) && asStr((e as any).to))
    .map((e: any): EdgeDef => ({
      from: asStr(e.from),
      to: asStr(e.to),
      two_way: e.two_way !== false, // default 雙向
    }))
    .filter((e) => e.from !== e.to)
    .slice(0, GRAPH_CAPS.edges);
  // Dedupe identical pairs (a→b twice, or a↔b duplicated in both directions).
  const seen = new Set<string>();
  return out.filter((e) => {
    const k1 = `${e.from}→${e.to}`;
    const k2 = e.two_way ? `${e.to}→${e.from}` : null;
    if (seen.has(k1) || (k2 && seen.has(k2))) return false;
    seen.add(k1);
    if (k2) seen.add(k2);
    return true;
  });
}

/** Coerce arbitrary JSON into a valid LocationGraph, or null if unusable.
 *  Legacy flat graphs (no travel_mode/containers/edges) coerce to
 *  travel_mode "free" — byte-identical v1 movement behavior. */
export function coerceLocationGraph(raw: any): LocationGraph | null {
  const nodesRaw = Array.isArray(raw?.nodes) ? raw.nodes : Array.isArray(raw) ? raw : null;
  if (!nodesRaw) return null;
  const nodes: LocationNode[] = nodesRaw
    .filter((n: any) => n && typeof n === "object" && asStr(n.id) && asStr(n.name))
    .map((n: any) => ({
      id: asStr(n.id),
      name: asStr(n.name),
      desc: asStr(n.desc),
      initial: STATUSES.includes(n.initial) ? n.initial : "hidden",
      unlock: coerceUnlock(n.unlock),
      evidence: coerceEvidence(n.evidence),
      on_enter: asStr(n.on_enter),
      locked_narration: asStr(n.locked_narration),
      stuck_hint: asStr(n.stuck_hint),
      discovers: asStrArr(n.discovers),
      node_image: asStr(n.node_image) || undefined,
      node_text: asStr(n.node_text) || undefined,
      container: asStr(n.container) || undefined,
      pos: coercePos(n.pos),
    }))
    .slice(0, GRAPH_CAPS.nodes);
  // Dedupe ids — first definition wins.
  const seen = new Set<string>();
  const deduped = nodes.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)));
  if (deduped.length === 0) return null;
  // At least one node must be initially enterable, or the game can never start.
  if (!deduped.some((n) => n.initial === "unlocked")) deduped[0].initial = "unlocked";

  const containers = coerceContainers(raw?.containers);
  const containerIds = new Set(containers.map((c) => c.id));
  // Drop dangling container references; a place with an unknown parent is
  // treated as top-level rather than silently vanishing.
  for (const n of deduped) {
    if (n.container && !containerIds.has(n.container)) n.container = undefined;
  }
  // Container/node ids must not collide (edges reference both namespaces).
  const nodeIds = new Set(deduped.map((n) => n.id));
  const validContainers = containers.filter((c) => !nodeIds.has(c.id));
  // Entry fallback: keep whatever is stored; runtime + validator handle a
  // missing/invalid entry (fallback = first child).
  const validIds = new Set([...Array.from(nodeIds), ...validContainers.map((c) => c.id)]);
  const edges = coerceEdges(raw?.edges).filter((e) => validIds.has(e.from) && validIds.has(e.to));

  return {
    version: 2,
    travel_mode: raw?.travel_mode === "edges" ? "edges" : "free",
    containers: validContainers,
    nodes: deduped,
    edges,
    npc_placements: coerceNpcPlacements(raw?.npc_placements),
    npc_encounters: coerceNpcEncounters(raw?.npc_encounters),
  };
}

/** Authoring-time validation — returns human-readable warnings (zh-TW).
 *  Pass `npcRefs` (the roster's valid NPC references — ids and/or names) to also
 *  validate NPC references.
 *  Pass `objectiveIds` (from the scenario's objective list) to also validate objective:<id> references. */
export function validateLocationGraph(
  graph: LocationGraph,
  npcRefs?: Set<string>,
  objectiveIds?: Set<string>
): string[] {
  const warnings: string[] = [];
  const shortLabels = new Map<string, Set<string>>();
  for (const { name, node } of locationNames(graph)) {
    const label = shortName(name).toLowerCase();
    const ids = shortLabels.get(label) ?? new Set<string>();
    ids.add(node.id);
    shortLabels.set(label, ids);
  }
  for (const [label, ids] of Array.from(shortLabels)) {
    if (ids.size > 1) warnings.push(`多個地點共用簡稱「${label}」，請使用可區分的全名。`);
  }

  // Truncation-cap warnings: coercion silently slices anything beyond these
  // caps, so a graph SITTING AT a cap may have lost authored content with no
  // error anywhere (the no-silent-caps rule).
  const capChecks: Array<[number, number, string]> = [
    [graph.nodes.length, GRAPH_CAPS.nodes, "地點"],
    [graph.containers.length, GRAPH_CAPS.containers, "區域"],
    [graph.edges.length, GRAPH_CAPS.edges, "路徑"],
    [graph.npc_placements.length, GRAPH_CAPS.npc_placements, "NPC 位置設定"],
    [graph.npc_encounters.length, GRAPH_CAPS.npc_encounters, "NPC 觸發事件"],
  ];
  for (const [len, cap, label] of capChecks) {
    if (len >= cap) warnings.push(`${label}數量已達上限 ${cap} — 超出上限的${label}會被系統直接忽略（不會報錯）。`);
  }
  for (const n of graph.nodes) {
    if (n.evidence.length >= GRAPH_CAPS.evidence_per_node) {
      warnings.push(`地點「${n.name}」的證物數量已達上限 ${GRAPH_CAPS.evidence_per_node} — 超出的證物會被忽略。`);
    }
  }

  const ids = new Set(graph.nodes.map((n) => n.id));
  const evidenceIds = new Set(graph.nodes.flatMap((n) => n.evidence.map((e) => e.id)));
  const evidenceTags = new Set(graph.nodes.flatMap((n) => n.evidence.flatMap((e) => e.tags)));

  function validateTerms(terms: UnlockTerm[][], context: string) {
    for (const group of terms) {
      for (const term of group) {
        const parts = term.split(":");
        const kind = parts[0];
        if (kind === "visit" || kind === "after") {
          if (!ids.has(parts[1] ?? "")) warnings.push(`${context} 引用了不存在的地點 id：${term}`);
          // Number("") is 0, so 「after:lake」 would silently mean something else.
          if (kind === "after" && !(parts[2]?.trim() && Number.isFinite(Number(parts[2])))) {
            warnings.push(`${context} 的 after 條件缺少回合數，永遠不會成立：${term}`);
          }
        } else if (kind === "item") {
          if (!evidenceIds.has(parts[1] ?? "")) warnings.push(`${context} 引用了不存在的證物 id：${term}`);
        } else if (kind === "count") {
          if (!evidenceTags.has(parts[1] ?? "")) warnings.push(`${context} 引用了沒有任何證物使用的標籤：${term}`);
          if (!Number.isFinite(Number(parts[2]))) warnings.push(`${context} 的 count 條件缺少數量：${term}`);
        } else if (kind === "round") {
          if (!Number.isFinite(Number(parts[1]))) warnings.push(`${context} 的 round 條件缺少回合數：${term}`);
        } else if (kind === "objective") {
          if (objectiveIds && !objectiveIds.has(parts[1] ?? "")) warnings.push(`${context} 引用了不存在的任務目標：${term}`);
        } else {
          warnings.push(`${context} 含無法識別的解鎖條件：${term}（支援 visit:/item:/count:/round:/after:/objective:）`);
        }
      }
    }
  }

  for (const n of graph.nodes) {
    for (const ref of n.discovers) {
      if (!ids.has(ref)) warnings.push(`地點「${n.name}」的 discovers 引用了不存在的地點 id：${ref}`);
    }
    validateTerms(n.unlock, `地點「${n.name}」的解鎖條件`);
    for (const e of n.evidence) if (e.when) validateTerms(e.when, `證物「${e.name}」的取得條件`);
    if (n.initial !== "unlocked" && n.unlock.length === 0) {
      // `discovers` only puts a place on the map as 🔒; it never opens it. This
      // used to be exempted here, so a "discovered" dead end passed as fine.
      warnings.push(
        graph.nodes.some((m) => m.discovers.includes(n.id))
          ? `地點「${n.name}」只靠 discovers 顯示在地圖上，但沒有 unlock 條件 — 玩家看得到、進不去。要讓人進去，請加 unlock（例如 visit:<上一個地點>）。`
          : `地點「${n.name}」沒有任何解鎖條件，也沒有其他地點能發現它 — 玩家永遠到不了。`
      );
    }
  }

  // ── v2 map-mode checks ──
  for (const c of graph.containers) {
    const children = graph.nodes.filter((n) => n.container === c.id);
    if (children.length === 0) {
      warnings.push(`區域「${c.name}」內沒有任何地點 — 遊戲中會被忽略。`);
      continue;
    }
    if (!c.entry || !children.some((n) => n.id === c.entry)) {
      warnings.push(`區域「${c.name}」沒有設定有效的入口地點 — 進入時會落在第一個子地點（建議明確設定）。`);
    }
  }
  if (graph.travel_mode === "edges") {
    // Stranded-node check: BFS over edges + container sibling links from every
    // initially-unlocked node. Unreachable place nodes can never be stood on.
    const adj = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      if (!adj.has(a)) adj.set(a, new Set());
      adj.get(a)!.add(b);
    };
    const entryOf = (cid: string) => {
      const c = graph.containers.find((x) => x.id === cid);
      if (!c) return null;
      const children = graph.nodes.filter((n) => n.container === cid);
      return children.some((n) => n.id === c.entry) ? c.entry : children[0]?.id ?? null;
    };
    const resolveEndpoint = (id: string): string | null =>
      ids.has(id) ? id : entryOf(id);
    for (const e of graph.edges) {
      const from = resolveEndpoint(e.from);
      const to = resolveEndpoint(e.to);
      if (!from || !to) continue;
      link(from, to);
      if (e.two_way) link(to, from);
    }
    for (const c of graph.containers) {
      if (!c.all_children_connected) continue;
      const children = graph.nodes.filter((n) => n.container === c.id);
      for (const a of children) for (const b of children) if (a.id !== b.id) link(a.id, b.id);
    }
    const queue = graph.nodes.filter((n) => n.initial === "unlocked").map((n) => n.id);
    const reached = new Set(queue);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const nxt of Array.from(adj.get(cur) ?? [])) {
        if (!reached.has(nxt)) { reached.add(nxt); queue.push(nxt); }
      }
    }
    for (const n of graph.nodes) {
      if (!reached.has(n.id)) {
        warnings.push(`地圖模式下地點「${n.name}」沒有任何路徑可以到達（不與任何起點連通）— 玩家永遠走不到。`);
      }
    }
  }

  for (const p of graph.npc_placements) {
    if (!ids.has(p.at)) warnings.push(`NPC「${p.npc}」的位置設定引用了不存在的地點 id：${p.at}`);
    if (npcRefs && p.npc && !npcRefs.has(p.npc)) warnings.push(`NPC 位置設定中的「${p.npc}」不在此劇本的 NPC 名單中。`);
    validateTerms(p.when, `NPC「${p.npc}」的位置條件`);
  }

  for (let i = 0; i < graph.npc_encounters.length; i++) {
    const e = graph.npc_encounters[i];
    if (npcRefs && e.npc && !npcRefs.has(e.npc)) warnings.push(`NPC 觸發事件中的「${e.npc}」不在此劇本的 NPC 名單中。`);
    validateTerms(e.when, `NPC「${e.npc}」觸發事件 ${i + 1} 的條件`);
    if (e.at && !ids.has(e.at) && !graph.containers.some((c) => c.id === e.at)) {
      warnings.push(`NPC「${e.npc}」觸發事件 ${i + 1} 的 at 引用了不存在的地點或區域 id：${e.at} — 這個事件永遠不會觸發。`);
    }
  }

  return warnings;
}

// ── State ─────────────────────────────────────────────────────────────────────

export function initLocationState(graph: LocationGraph): LocationState {
  const status: Record<string, LocationStatus> = {};
  for (const n of graph.nodes) status[n.id] = n.initial;
  const first = graph.nodes.find((n) => n.initial === "unlocked");
  return {
    current: first?.id ?? null,
    positions: {},
    status,
    visited: first ? [first.id] : [],
    visited_by: {},
    entered_round: first ? { [first.id]: 1 } : {},
    evidence_found: [],
    stuck_counter: 0,
    encounters_fired: [],
    encounters_armed: {},
    npc_moves: {}, npc_chases: {}, clues_shown: [],
  };
}

export function coerceLocationState(raw: any, graph: LocationGraph): LocationState {
  if (!raw || typeof raw !== "object") return initLocationState(graph);
  const base = initLocationState(graph);
  const status: Record<string, LocationStatus> = { ...base.status };
  if (raw.status && typeof raw.status === "object") {
    for (const [k, v] of Object.entries(raw.status)) {
      if (status[k] !== undefined && STATUSES.includes(v as LocationStatus)) status[k] = v as LocationStatus;
    }
  }
  // Per-character positions: keep only entries pointing at known nodes.
  const positions: Record<string, string> = {};
  if (raw.positions && typeof raw.positions === "object") {
    for (const [cid, nid] of Object.entries(raw.positions)) {
      if (typeof nid === "string" && status[nid] !== undefined) positions[cid] = nid;
    }
  }
  return {
    pending_beats: Array.isArray(raw.pending_beats) ? raw.pending_beats.filter((p: any) =>
      p && Object.prototype.hasOwnProperty.call(status, p.node) && (p.beat === "entry" || (Number.isInteger(p.beat) && graph.npc_encounters[p.beat]))) : [],
    current: typeof raw.current === "string" && status[raw.current] ? raw.current : base.current,
    positions,
    status,
    visited: asStrArr(raw.visited).filter((id) => status[id] !== undefined),
    visited_by:
      raw.visited_by && typeof raw.visited_by === "object"
        ? Object.fromEntries(
            Object.entries(raw.visited_by as Record<string, unknown>)
              .filter(([k]) => status[k] !== undefined)
              .map(([k, v]) => [k, asStrArr(v)])
          )
        : {},
    entered_round:
      raw.entered_round && typeof raw.entered_round === "object"
        ? Object.fromEntries(
            Object.entries(raw.entered_round).filter(
              ([k, v]) => status[k] !== undefined && Number.isFinite(Number(v))
            ).map(([k, v]) => [k, Number(v)])
          )
        : base.entered_round,
    evidence_found: asStrArr(raw.evidence_found),
    stuck_counter: Number.isFinite(Number(raw.stuck_counter)) ? Number(raw.stuck_counter) : 0,
    encounters_fired: asStrArr(raw.encounters_fired),
    encounters_armed:
      raw.encounters_armed && typeof raw.encounters_armed === "object"
        ? Object.fromEntries(
            Object.entries(raw.encounters_armed)
              .filter(([, v]) => Number.isFinite(Number(v)))
              .map(([k, v]) => [k, Number(v)])
          )
        : {},
    npc_moves:
      raw.npc_moves && typeof raw.npc_moves === "object"
        ? Object.fromEntries(
            Object.entries(raw.npc_moves as Record<string, any>)
              .filter(([, v]) => v && Number.isInteger(v.row) &&
                (v.at === null ? Number.isInteger(v.back) : typeof v.at === "string" && status[v.at] !== undefined))
              .map(([k, v]) => [k, { at: v.at as string | null, row: v.row as number, ...(Number.isInteger(v.back) ? { back: v.back as number } : {}) }])
          )
        : {},
    clues_shown: Array.isArray(raw.clues_shown) ? raw.clues_shown.filter((x: unknown): x is string => typeof x === "string") : [],
    npc_chases:
      raw.npc_chases && typeof raw.npc_chases === "object"
        ? Object.fromEntries(
            Object.entries(raw.npc_chases as Record<string, any>)
              .filter(([, v]) => v && Number.isInteger(v.used))
              .map(([k, v]) => {
                const live = typeof v.to === "string" && status[v.to] !== undefined && Number.isInteger(v.due);
                return [k, { to: live ? (v.to as string) : null, due: live ? (v.due as number) : null, used: v.used as number }];
              })
          )
        : {},
  };
}

// ── Condition evaluation (pure code — no AI) ──────────────────────────────────

function evalTerm(
  term: UnlockTerm,
  state: LocationState,
  graph: LocationGraph,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike
): boolean {
  const parts = term.split(":");
  switch (parts[0]) {
    case "visit":
      return state.visited.includes(parts[1] ?? "");
    case "item":
      return state.evidence_found.includes(parts[1] ?? "");
    case "count": {
      const tag = parts[1] ?? "";
      const need = Number(parts[2]);
      if (!tag || !Number.isFinite(need)) return false;
      const have = graph.nodes
        .flatMap((n) => n.evidence)
        .filter((e) => state.evidence_found.includes(e.id) && e.tags.includes(tag)).length;
      return have >= need;
    }
    case "round":
      return currentRound >= Number(parts[1]);
    case "after": {
      const entered = state.entered_round[parts[1] ?? ""];
      return entered !== undefined && currentRound - entered >= Number(parts[2]);
    }
    case "objective":
      return objectiveProgress[parts[1] ?? ""]?.done === true;
    default:
      return false;
  }
}

function condSatisfied(
  when: UnlockTerm[][],
  state: LocationState,
  graph: LocationGraph,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike
): boolean {
  if (when.length === 0) return true;
  return when.some((group) => group.every((t) => evalTerm(t, state, graph, currentRound, objectiveProgress)));
}

// Empty fallbacks so callers WITHOUT a location system (no graph/state) can still
// evaluate the location-free terms (round:/objective:). item:/visit:/count:/after:
// simply return false against these empties, which is the safe "still locked"
// default for a scenario that gates on evidence it has no location system for.
const EMPTY_LOCATION_STATE: LocationState = {
  current: null, positions: {}, status: {}, visited: [], visited_by: {}, entered_round: {}, evidence_found: [],
  stuck_counter: 0, encounters_fired: [], encounters_armed: {}, npc_moves: {}, npc_chases: {}, clues_shown: [],
};
const EMPTY_LOCATION_GRAPH: LocationGraph = {
  version: 2, travel_mode: "free", containers: [], nodes: [], edges: [],
  npc_placements: [], npc_encounters: [],
};

/**
 * Public, null-tolerant evaluator for the shared `string[][]` unlock-condition
 * grammar (used by the NPC-knowledge gate as well as location unlocks). An empty
 * `when` means "always satisfied". Pass whatever location state/graph exist;
 * null is fine for scenarios with no location system.
 */
export function evalUnlockConditions(
  when: UnlockTerm[][],
  state: LocationState | null,
  graph: LocationGraph | null,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {}
): boolean {
  return condSatisfied(
    when,
    state ?? EMPTY_LOCATION_STATE,
    graph ?? EMPTY_LOCATION_GRAPH,
    currentRound,
    objectiveProgress
  );
}

function unlockSatisfied(
  node: LocationNode,
  state: LocationState,
  graph: LocationGraph,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike
): boolean {
  if (node.unlock.length === 0) return false; // no conditions → only discovers[]/initial can open it
  return node.unlock.some((group) => group.every((t) => evalTerm(t, state, graph, currentRound, objectiveProgress)));
}

export interface UnlockChanges {
  unlocked: LocationNode[];
  discovered: LocationNode[];
}

/** Re-evaluate every non-unlocked node. Mutates state.status; returns changes.
 *  A node whose conditions are met goes straight to "unlocked" (even from
 *  hidden — finding the way IS the discovery). */
export function evaluateUnlocks(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {}
): UnlockChanges {
  const changes: UnlockChanges = { unlocked: [], discovered: [] };
  for (const node of graph.nodes) {
    if (state.status[node.id] === "unlocked") continue;
    if (unlockSatisfied(node, state, graph, currentRound, objectiveProgress)) {
      state.status[node.id] = "unlocked";
      changes.unlocked.push(node);
    }
  }
  return changes;
}

/** Mark nodes listed in `discovers` of an entered node: hidden → discovered. */
export function applyDiscovers(graph: LocationGraph, state: LocationState, enteredNodeId: string): LocationNode[] {
  const node = graph.nodes.find((n) => n.id === enteredNodeId);
  if (!node) return [];
  const out: LocationNode[] = [];
  for (const id of node.discovers) {
    if (state.status[id] === "hidden") {
      state.status[id] = "discovered";
      const ref = graph.nodes.find((n) => n.id === id);
      if (ref) out.push(ref);
    }
  }
  return out;
}

/**
 * Return NPC names present at the current node this turn.
 *
 * For each unique NPC, find all placements in order. The LAST satisfied row
 * determines where the NPC is. If that row's `at` is the current node, the
 * NPC is present.
 */
export function evaluateNpcPlacements(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {},
  atNode?: string | null,
  /** Groups rows by canonical NPC (id- and name-refs to one NPC are one NPC)
   *  and keys encounter moves. Without it refs are compared raw. */
  roster: NpcRef[] = []
): string[] {
  const scene = atNode ?? state.current;
  if (!scene || graph.npc_placements.length === 0) return [];

  const present: string[] = [];
  placementRowsByNpc(graph, roster).forEach((rows, key) => {
    if (npcNodeFromRows(rows, key, graph, state, currentRound, objectiveProgress) === scene) {
      present.push(graph.npc_placements[rows[0]].npc);
    }
  });
  return present;
}

/** Placement rows per NPC (indices into graph.npc_placements, in order),
 *  keyed by npcStateKey. Insertion order = first appearance. */
function placementRowsByNpc(graph: LocationGraph, roster: NpcRef[]): Map<string, number[]> {
  const byNpc = new Map<string, number[]>();
  graph.npc_placements.forEach((p, i) => {
    const key = npcStateKey(p.npc, roster);
    if (!byNpc.has(key)) byNpc.set(key, []);
    byNpc.get(key)!.push(i);
  });
  return byNpc;
}

/** Index of the LAST satisfied row ("last satisfied wins"), or -1. */
function lastSatisfiedRow(
  rows: number[],
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike
): number {
  let last = -1;
  for (const i of rows) {
    if (condSatisfied(graph.npc_placements[i].when, state, graph, currentRound, objectiveProgress)) last = i;
  }
  return last;
}

/** The recorded move of an NPC while it still counts: made under the row now in
 *  force, and not past the round they were due back. */
function moveInForce(state: LocationState, key: string, row: number, currentRound: number) {
  const move = state.npc_moves?.[key];
  return move && move.row === row && (move.back === undefined || currentRound < move.back) ? move : null;
}

/** Index of the placement row an NPC is under now; -1 = none. */
export function placementRowInForce(graph: LocationGraph, state: LocationState, currentRound: number,
  objectiveProgress: ObjectiveProgressLike, npcRef: string, roster: NpcRef[]): number {
  return lastSatisfiedRow(placementRowsByNpc(graph, roster).get(npcStateKey(npcRef, roster)) ?? [], graph, state, currentRound, objectiveProgress);
}

/** Where one placed NPC stands now. A fired encounter's move wins while the
 *  row it was made under is still the one in force; once the creator's
 *  schedule moves on (「第 5 回合後在碼頭」), the schedule wins again. */
function npcNodeFromRows(
  rows: number[],
  key: string,
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike
): string | null {
  const last = lastSatisfiedRow(rows, graph, state, currentRound, objectiveProgress);
  const move = moveInForce(state, key, last, currentRound);
  if (move) return move.at;
  return last >= 0 ? graph.npc_placements[last].at : null;
}

/**
 * Where the server currently places ONE NPC: the node of their last satisfied
 * placement (same "last satisfied wins" rule as evaluateNpcPlacements — and,
 * like it, a fired encounter's move while that row is in force), or
 * null when the NPC has no placement at all (a follow-the-action NPC) or the
 * ref matches no placement. Used to tell a player WHERE an NPC they named is,
 * instead of a bare "not here" — the narration may have just shown that NPC
 * at the door while the placement still has them in the room.
 */
export function npcPlacementNode(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike,
  npcRef: string,
  roster: NpcRef[]
): string | null {
  const key = npcStateKey(npcRef, roster);
  const rows = placementRowsByNpc(graph, roster).get(key);
  return rows ? npcNodeFromRows(rows, key, graph, state, currentRound, objectiveProgress) : null;
}

export interface NpcAnchorLike {
  alive?: boolean;
  hp?: number;
  at_node?: string;
}

/** True when runtime npc_states marks this NPC dead (alive === false or hp <= 0),
 *  resolving both stable id and legacy display-name keys. */
export function isNpcDead(
  npcRef: string,
  roster: NpcRef[] = [],
  npcStates: Record<string, NpcAnchorLike> = {},
): boolean {
  const st = npcStateEntry(npcRef, roster, npcStates);
  return !!st && (st.alive === false || (typeof st.hp === "number" && st.hp <= 0));
}

export type NpcPresence =
  | { kind: "at"; node: string }
  | { kind: "offstage" }
  | { kind: "unanchored" };

/** Single shared NPC presence rule on a LocationGraph.
 *  1) Placed NPCs: npc_placements (+ state.npc_moves) always win over any at_node.
 *  2) Unplaced NPCs the story sent somewhere: there, until they are due back.
 *  3) Other unplaced NPCs: a valid unlocked at_node pins them to that room; otherwise
 *     they are "unanchored". */
export function resolveNpcPresence(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike,
  npcRef: string,
  roster: NpcRef[] = [],
  npcStates: Record<string, NpcAnchorLike> = {},
): NpcPresence {
  const key = npcStateKey(npcRef, roster);
  const rows = placementRowsByNpc(graph, roster).get(key);
  if (rows && rows.length > 0) {
    const node = npcNodeFromRows(rows, key, graph, state, currentRound, objectiveProgress);
    return node ? { kind: "at", node } : { kind: "offstage" };
  }
  const move = moveInForce(state, key, -1, currentRound);
  if (move) return move.at ? { kind: "at", node: move.at } : { kind: "offstage" };
  const anchored = npcStateEntry(key, roster, npcStates)?.at_node;
  if (anchored && state.status[anchored] === "unlocked" && graph.nodes.some((n) => n.id === anchored)) {
    return { kind: "at", node: anchored };
  }
  return { kind: "unanchored" };
}

/** Canonical keys of every NPC confirmed present at `atNode` (placed here OR
 *  unplaced with a valid unlocked `at_node === atNode`). */
export function npcsPresentAt(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {},
  atNode?: string | null,
  roster: NpcRef[] = [],
  npcStates: Record<string, NpcAnchorLike> = {},
): string[] {
  const scene = atNode ?? state.current;
  if (!scene) return [];
  const candidates = new Set<string>([
    ...graph.npc_placements.map((p) => npcStateKey(p.npc, roster)),
    ...roster.map((n) => npcStateKey(n.id ?? n.name, roster)),
    ...Object.keys(npcStates).map((r) => npcStateKey(r, roster)),
  ]);
  return Array.from(candidates).filter((key) => {
    const p = resolveNpcPresence(graph, state, currentRound, objectiveProgress, key, roster, npcStates);
    return p.kind === "at" && p.node === scene;
  });
}

/**
 * Fire any NPC encounters whose conditions just became true.
 * Mutates state.encounters_fired so each fires at most once per room.
 * Returns living encounters and authored beats that may survive an NPC’s death.
 *
 * Split-party: everything is relative to the ACTING character (`actorNode`).
 * The `at` gate used to read the legacy `current` mirror — the LAST MOVER —
 * so an encounter set for 走廊 fired on the turn of a player still in 房間
 * (because someone else had just walked into 走廊), and the beat was narrated
 * into the wrong scene.
 *
 * A fired encounter also moves a living placed NPC to the actor's node (recorded in
 * state.npc_moves) so presence, combat and the next turn's scene agree with
 * what the GM is about to narrate. The caller handles unplaced NPC anchors.
 */
export function evaluateEncounters(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {},
  actorNode: string | null = null,
  roster: NpcRef[] = [],
  npcStates: Record<string, NpcAnchorLike> = {},
): NpcEncounter[] {
  if (graph.npc_encounters.length === 0) return [];
  const here = actorNode ?? state.current;
  const rowsByNpc = placementRowsByNpc(graph, roster);
  const fired: NpcEncounter[] = [];
  for (let i = 0; i < graph.npc_encounters.length; i++) {
    const enc = graph.npc_encounters[i];
    const key = `enc:${i}`;
    if (state.encounters_fired.includes(key)) continue;
    // encounters need an explicit when (they can't fire "always" — that would
    // be every turn)
    if (enc.when.length === 0) continue;
    if (!condSatisfied(enc.when, state, graph, currentRound, objectiveProgress)) continue;
    // Armed: the condition holds. Remember when, so `delay` counts from here
    // even if the party wanders off before the gate opens.
    if (state.encounters_armed[key] === undefined) state.encounters_armed[key] = currentRound;
    if (enc.delay && currentRound - state.encounters_armed[key] < enc.delay) continue;
    if (enc.at && !isAtOrInside(enc.at, here, graph)) continue;
    state.encounters_fired.push(key);
    const dead = isNpcDead(enc.npc, roster, npcStates);
    if (dead && !enc.beat.trim()) continue;
    fired.push(enc);
    if (dead) continue;

    const npcKey = npcStateKey(enc.npc, roster);
    const rows = rowsByNpc.get(npcKey);
    if (!rows) delete state.npc_moves?.[npcKey]; // the event brings them back from wherever they went
    if (rows && here && npcNodeFromRows(rows, npcKey, graph, state, currentRound, objectiveProgress) !== here) {
      if (!state.npc_moves) state.npc_moves = {};
      state.npc_moves[npcKey] = { at: here, row: lastSatisfiedRow(rows, graph, state, currentRound, objectiveProgress) };
    }
  }
  return fired;
}

/** Is `nodeId` the node `id`, or inside container `id`? */
function isAtOrInside(id: string, nodeId: string | null, graph: LocationGraph): boolean {
  if (!nodeId) return false;
  if (nodeId === id) return true;
  const node = graph.nodes.find((n) => n.id === nodeId);
  return !!node && node.container === id;
}

// ── Split-party v1: per-character positions ───────────────────────────────────

/** Where a character stands. Fallback chain keeps every legacy room working:
 *  positions[id] → the party's legacy `current` → the first unlocked node. */
export function positionOf(state: LocationState, characterId: string, graph: LocationGraph): string | null {
  const pos = state.positions?.[characterId];
  if (pos && state.status[pos] !== undefined) return pos;
  if (state.current && state.status[state.current] !== undefined) return state.current;
  const firstOpen = graph.nodes.find((n) => state.status[n.id] === "unlocked");
  return firstOpen?.id ?? null;
}

/** Move ONE character. Mutates state: sets their position, mirrors the legacy
 *  `current` (old readers keep working), and — on the first visit BY ANYONE —
 *  marks visited/entered_round and fires the node's discovers (shared party
 *  knowledge ✓). Returns what changed for the caller's logging. */
export function applyActorMove(
  graph: LocationGraph,
  state: LocationState,
  characterId: string,
  nodeId: string,
  currentRound: number,
): { firstVisit: boolean; discovered: LocationNode[] } {
  state.stuck_counter = 0;
  if (!state.positions) state.positions = {};
  state.positions[characterId] = nodeId;
  state.current = nodeId; // legacy mirror
  if (!state.visited_by) state.visited_by = {};
  const beenHere = state.visited_by[nodeId] ?? (state.visited_by[nodeId] = []);
  if (!beenHere.includes(characterId)) beenHere.push(characterId);
  if (state.visited.includes(nodeId)) return { firstVisit: false, discovered: [] };
  state.visited.push(nodeId);
  state.entered_round[nodeId] = currentRound;
  const discovered = applyDiscovers(graph, state, nodeId);
  return { firstVisit: true, discovered };
}

/** Has the WHOLE party (living members only) made it to this place? Nobody may
 *  still be on the way: if one stands there, all must. When nobody stands there
 *  any more, everyone must have been there at some point. */
export function partyGathered(state: LocationState, graph: LocationGraph, nodeId: string, members: string[]): boolean {
  if (members.length === 0) return state.visited.includes(nodeId);
  const there = members.filter((id) => positionOf(state, id, graph) === nodeId);
  if (there.length > 0) return there.length === members.length;
  const start = graph.nodes.find((n) => n.initial === "unlocked")?.id;
  return nodeId === start || members.every((id) => state.visited_by?.[nodeId]?.includes(id));
}

// Prepare one working copy before validating any action. Seed legacy positions
// before moving the current mirror so teammates keep their own origins.
export function prepareLocationTurn(graph: LocationGraph, raw: unknown, chars: readonly { id: string }[],
  round: number, progress: ObjectiveProgressLike) {
  const fresh = !raw || (typeof raw === "object" && !Object.keys(raw).length);
  const state = fresh ? initLocationState(graph) : coerceLocationState(raw, graph);
  // Legacy seeding cannot establish where a past narration happened.
  const savedPositions = { ...state.positions };
  for (const c of chars) {
    const pos = positionOf(state, c.id, graph);
    if (pos) state.positions[c.id] = pos;
  }
  const discovered = fresh && state.current ? applyDiscovers(graph, state, state.current) : [];
  const { unlocked } = evaluateUnlocks(graph, state, round, progress);
  return { state, fresh, discovered, unlocked, savedPositions };
}

export function refreshLocationProgress(graph: LocationGraph, state: LocationState, round: number,
  progress: ObjectiveProgressLike, node: string | null, roster: NpcRef[], phase: "action" | "late" | "wrap",
  npcStates: Record<string, NpcAnchorLike> = {}) {
  const { unlocked } = evaluateUnlocks(graph, state, round, progress);
  const encounters = phase === "wrap" ? [] : evaluateEncounters(graph, state, round, progress, node, roster, npcStates);
  if (unlocked.length || encounters.some((enc) => !isNpcDead(enc.npc, roster, npcStates))) state.stuck_counter = 0;
  if (phase === "late" && node) {
    for (const enc of encounters) (state.pending_beats ??= []).push({ node, beat: graph.npc_encounters.indexOf(enc) });
  }
  return { unlocked, encounters };
}

export function enterLocation(graph: LocationGraph, state: LocationState, actor: string, node: LocationNode, round: number, late: boolean) {
  const arrival = applyActorMove(graph, state, actor, node.id, round);
  if (late && arrival.firstVisit && node.on_enter) (state.pending_beats ??= []).push({ node: node.id, beat: "entry" });
  return arrival;
}
/** Solo-combat rule: a hostile NPC attacks only characters located at ITS node
 *  (and still standing). Characters without a position entry fall back through
 *  positionOf, so legacy rooms behave as before (everyone at `current`). */
export function eligibleCombatTargets<T extends { id: string; hp: number }>(
  characters: T[],
  state: LocationState,
  npcNode: string,
  graph: LocationGraph,
): T[] {
  return characters.filter((c) => c.hp > 0 && positionOf(state, c.id, graph) === npcNode);
}

// ── v2 runtime: adjacency, exits, reachability ────────────────────────────────

/** Resolve a container id to the place node the party lands on when entering
 *  it — the configured entry, or the first child as fallback. */
export function entryNodeOf(graph: LocationGraph, containerId: string): LocationNode | null {
  const c = graph.containers.find((x) => x.id === containerId);
  if (!c) return null;
  const children = graph.nodes.filter((n) => n.container === containerId);
  if (children.length === 0) return null;
  return children.find((n) => n.id === c.entry) ?? children[0];
}

/** Directed adjacency between PLACE nodes: edges (container endpoints resolved
 *  to their entry node) plus sibling links inside all_children_connected
 *  containers. Pure structure — lock status is applied by the callers. */
export function buildAdjacency(graph: LocationGraph): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a)!.add(b);
  };
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const resolve = (id: string): string | null =>
    nodeIds.has(id) ? id : entryNodeOf(graph, id)?.id ?? null;
  for (const e of graph.edges) {
    const from = resolve(e.from);
    const to = resolve(e.to);
    if (!from || !to || from === to) continue;
    link(from, to);
    if (e.two_way) link(to, from);
  }
  for (const c of graph.containers) {
    if (!c.all_children_connected) continue;
    const kids = graph.nodes.filter((n) => n.container === c.id);
    for (const a of kids) for (const b of kids) if (a.id !== b.id) link(a.id, b.id);
  }
  return adj;
}

export interface ComputedExits {
  /** One directed hop in edges mode, or every other unlocked node in free mode. */
  open: LocationNode[];
  /** Visible but not enterable（看得到但進不去）: discovered nodes, plus locked
   *  children of the current container when it shows locked children. */
  locked: LocationNode[];
}

/** The authoritative per-turn exit computation used by the GM directive, the
 *  travel matcher and the player panel.
 *  `fromNode` (split-party): the character's own node; omitted/null falls back
 *  to the legacy party position. */
export function computeExits(graph: LocationGraph, state: LocationState, fromNode?: string | null): ComputedExits {
  const origin = fromNode ?? state.current;
  if (graph.travel_mode !== "edges") {
    return {
      open: graph.nodes.filter((n) => n.id !== origin && state.status[n.id] === "unlocked"),
      locked: graph.nodes.filter((n) => state.status[n.id] === "discovered"),
    };
  }
  if (!origin) return { open: [], locked: [] };
  const neighbors = buildAdjacency(graph).get(origin);
  const open = graph.nodes.filter(n => n.id !== origin && neighbors?.has(n.id) && state.status[n.id] === "unlocked");
  const lockedIds = new Set(graph.nodes.filter(n => state.status[n.id] === "discovered").map(n => n.id));
  // Standing inside a container that shows its locked children reveals them
  // (walking into the flat, you can see the bedroom door) — any status.
  const curNode = graph.nodes.find((n) => n.id === origin);
  const curContainer = curNode?.container ? graph.containers.find((c) => c.id === curNode.container) : null;
  if (curContainer?.show_locked_children) {
    for (const n of graph.nodes) {
      if (n.container === curContainer.id && state.status[n.id] !== "unlocked") lockedIds.add(n.id);
    }
  }
  const locked = graph.nodes.filter(n => lockedIds.has(n.id) && n.id !== origin);
  return { open, locked };
}

/** For an unlocked-but-unreachable target: is there ANY physical path, and if
 *  so which locked node blocks it first? (Ignores lock status while walking,
 *  then reports the first non-open node on the found path.) */
export function findPathBlocker(
  graph: LocationGraph,
  state: LocationState,
  targetId: string,
  fromNode?: string | null
): { hasPath: boolean; blocker: LocationNode | null } {
  const origin = fromNode ?? state.current;
  if (!origin) return { hasPath: false, blocker: null };
  const adj = buildAdjacency(graph);
  const parent = new Map<string, string>();
  const queue = [origin];
  const seen = new Set<string>([origin]);
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === targetId) break;
    for (const nxt of Array.from(adj.get(cur) ?? [])) {
      if (seen.has(nxt)) continue;
      seen.add(nxt);
      parent.set(nxt, cur);
      queue.push(nxt);
    }
  }
  if (!seen.has(targetId)) return { hasPath: false, blocker: null };
  // Reconstruct origin → target and report the first non-unlocked hop.
  const path: string[] = [];
  for (let cur: string | undefined = targetId; cur && cur !== origin; cur = parent.get(cur)) path.unshift(cur);
  for (const id of path) {
    if (state.status[id] !== "unlocked") {
      return { hasPath: true, blocker: graph.nodes.find((n) => n.id === id) ?? null };
    }
  }
  return { hasPath: true, blocker: null };
}

// ── Fuzzy matching (shared with the media-reveal logic style) ─────────────────

function shortName(name: string): string {
  return name.trim().split(/[：:，,。．\.\n——–\-（(【\[]/)[0].trim().slice(0, 30);
}

function nameSegments(sn: string): string[] {
  return sn
    .split(/[的之\s、與和及\/]+/)
    .map((t) => t.trim())
    // Require longer segments than the generic media-reveal matcher: a 2-char
    // CJK overlap is common enough in ordinary sentences to false-positive as
    // "the party wants to travel here" (e.g. an action mentioning an item or
    // verb that coincidentally shares 2 characters with a location's name).
    .filter((t) => (/^[\x00-\x7F]+$/.test(t) ? t.length >= 4 : t.length >= 3));
}

function mentionScore(actionLower: string, name: string): number {
  const sn = shortName(name);
  if (!sn) return 0;
  if (actionLower.includes(sn.toLowerCase())) return sn.length + 100;
  let best = 0;
  for (const seg of nameSegments(sn)) {
    if (actionLower.includes(seg.toLowerCase()) && seg.length > best) best = seg.length;
  }
  return best;
}

interface LocationName { name: string; node: LocationNode; alias?: boolean }

function locationNames(graph: LocationGraph): LocationName[] {
  const names: LocationName[] = graph.nodes.map(node => ({ name: node.name, node }));
  for (const c of graph.containers) {
    const entry = entryNodeOf(graph, c.id);
    if (entry) names.push({ name: c.name, node: entry, alias: true });
  }
  return names;
}

export function locationLabel(node: LocationNode, graph: LocationGraph, state: LocationState, origin?: string | null): string {
  const short = shortName(node.name);
  const visibleDoors = computeExits(graph, state, origin).locked;
  const isVisible = (id: string) => state.status[id] !== "hidden" || visibleDoors.some(d => d.id === id);
  const full = node.name.trim();
  const fullCollision = graph.nodes.some(n => n.id !== node.id && isVisible(n.id) && n.name.trim().toLowerCase() === full.toLowerCase());
  if (fullCollision && node.container) {
    const reg = graph.containers.find(c => c.id === node.container);
    const entry = reg ? entryNodeOf(graph, reg.id) : null;
    if (reg && (!entry || isVisible(entry.id) || graph.nodes.some(n => n.container === reg.id && isVisible(n.id)))) {
      return `${shortName(reg.name) || reg.name.trim()} › ${full}`;
    }
  }
  const collision = locationNames(graph).some(n => n.node.id !== node.id && isVisible(n.node.id) &&
    shortName(n.name).toLowerCase() === short.toLowerCase());
  return collision || !short ? full : short;
}

const normalizePlace = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
type PlaceMatch = LocationNode | "ambiguous" | null;

/** Rank whole identities before aliases. For embedded mentions, a containing
 * name masks its own substrings but never masks a second separate destination. */
function matchPlace(raw: string, graph: LocationGraph, exactOnly = false): PlaceMatch {
  const text = normalizePlace(raw);
  if (!text) return null;
  const hits: { node: LocationNode; start: number; end: number; rank: number }[] = [];
  for (const { name, node, alias } of locationNames(graph)) {
    const full = normalizePlace(name);
    const short = normalizePlace(shortName(name));
    const numericAlias = full.match(/^\d+([\u3400-\u9fff]{2,})$/)?.[1];
    const forms = new Set([full, short]);
    if (numericAlias && numericAlias !== "房間" && numericAlias === text) forms.add(numericAlias);
    if (!exactOnly) {
      for (const segment of full.split(/[\s的之、與和及/:()[\]–—-]+/)) {
        if (/^[\u3400-\u9fff]{3,}$|^[a-z]{4,}$/i.test(segment)) forms.add(segment);
      }
      // The entire destination object can abbreviate a longer authored name.
      if (/^[\u3400-\u9fff]{3,}$|^[a-z]{4,}$/i.test(text) && full.includes(text)) forms.add(text);
    }
    for (const form of Array.from(forms)) {
      if (!form) continue;
      const whole = text === form;
      if (exactOnly && !whole) continue;
      for (let start = text.indexOf(form); start >= 0; start = text.indexOf(form, start + form.length)) {
        const end = start + form.length;
        if (!whole && /^[a-z0-9 ]+$/i.test(form) &&
            (/[a-z0-9]/i.test(text[start - 1] ?? "") || /[a-z0-9]/i.test(text[end] ?? ""))) continue;
        const rank = !whole ? 0 : form === full && !alias ? 3 : form === short || form === full || form === numericAlias ? 2 : 1;
        hits.push({ node, start, end, rank });
      }
    }
  }
  const rank = hits.reduce((best, hit) => Math.max(best, hit.rank), 0);
  const winners = hits.filter(h => h.rank === rank && (rank > 0 || !hits.some(other =>
    other.start <= h.start && h.end <= other.end && (other.start < h.start || h.end < other.end))));
  const ids = new Map(winners.map(h => [h.node.id, h.node]));
  return ids.size > 1 ? "ambiguous" : winners[0]?.node ?? null;
}

export type Movement =
  | { kind: "local"; search: boolean }
  | { kind: "walk"; node: LocationNode; pure: boolean }
  | { kind: "searchAt"; node: LocationNode }
  | { kind: "unresolvedTravel" | "leaveMap" }
  | { kind: "declined"; wall?: TravelDirective };

const searchSkill = /^(?:spot_hidden|listen|library_use|track|navigate|natural_world|偵查|聆聽|圖書館使用|追蹤|導航|自然學)$/;
const searchVerb = /搜|調查|檢查|查看|探索|翻找|偵查|察看|閱|讀|search|investigate|examin|inspect|look|explor|read/i;
const motion = /^(?:前往|出發(?:前往|去|到)?|移動(?:到|去|往)?|趕往|返回|回去|回到|折返|繞到|步向|過去|進入|(?:搭|坐|乘)(?:車|電梯|升降機)(?:前往|去|到|往|回|返|上|落)|(?:搭|坐|乘)車|(?:返|落|上|出|入)(?:去|到)|(?:走|跑|逃|衝|趕|爬|行|奔|溜|潛|闖|踏|退)?(?:去|到|往|向|回|返|進|入|出|上|落|下)|搭|坐|乘|走近|行近|行埋|靠近|(?:travel (?:back(?: to)?|to)|head (?:back(?: to)?|to)|return to|move to|go(?: back)?(?: to)?|walk to|run to|approach|enter|take|ride)\b(?: the\b)?)\s*/;
const movementSubject = /^(?:我們|我哋|大家|咱們|我|(?:i(?:'ll| will| want to)?|we(?:'ll| will)?|let's)\b)?\s*(?:想要|想|要|決定)?\s*/;
const movementModifier = /^(?:先|快點|快啲|趕快|快|馬上|立刻|立即|一起|一齊|悄悄|小心|轉身|慢慢|(?:first|quickly|quietly)\b)\s*/;
const casualTail = /^(?:看看|看一看|睇下|望望|一下|一趟|躲起來|匿埋|休息一下|去|來|嚟|look around)$/;
const searchTail = /^(?:仔細)?(?:搜查|搜索|偵查|調查|檢查|查看|翻找|找找|搵搵|search\b|inspect\b)\s*(.*)$/;
const searchObject = /^(?:一下|線索|鑰匙|證據|香爐|抽屜|四周|現場|這裡|此處|the room)$/;
const caution = /^(?:小心|絕對)?(?:不要|別|唔好)(?:驚動[^再去返到回或]{1,8}|(?:去|進入)(.+))$/;
const purposeLead = /^(?:並|再|後|順便|and )\s*/;
/** Reading or looking at something on arrival (「走到門口，看貼在門後的守則」).
 *  看守／看管／看護 are jobs, not looking. */
const lookTail = /^(?:仔細|慢慢)?(?:閱讀|細讀|讀|觀察|打量|看(?!守(?!則)|管(?!理)|護)(?:一?看|一下)?)\s*(.+)$/;
/** One thing at the destination (「冰箱」「貼在門後的守則」). Not one that hides a
 *  second act or another journey, nor a room that is not on the map. */
const oneThing = (object: string) => object.length <= 20 &&
  !/再|並|然後|去|回|返|進|離|往|拿|取|撕|帶|搶|偷|打|攻|殺|給|問|叫|或|及|和|跟|定係/.test(object) &&
  !/(?:室|廳|通道|走廊|樓|房|房間|單位|room)$/.test(object);
/** The one thing a look tail is about, or null. */
const looksAt = (tail: string): string | null => {
  const object = casualTail.test(tail) ? undefined : lookTail.exec(tail)?.[1];
  return object && oneThing(object) ? object : null;
};
/** Getting out of the door before the clause that names the destination. */
const leadIn = /^(?:(?:輕輕|直接)?(?:打開|推開|拉開|開)(?:木|大|房|鐵)?門(?:(?:走|逃|跑|衝)?出去|(?:走出|離開)房間|離開)?|(?:走|逃|跑|衝)出(?:去|房間|門口|門外|門)|出門|離開房間|站起來|站起身|起身)$/;

const compactPlace = (value: string) => normalizePlace(value)
  .replace(/([\d\u3400-\u9fff]) (?=[\u3400-\u9fff])|([\u3400-\u9fff]) (?=\d)/g, "$1$2");

function typedPlaces(graph: LocationGraph, state: LocationState, origin: string | null, exits: ComputedExits) {
  const visible = new Set([origin, ...exits.locked.map(node => node.id)]);
  for (const node of graph.nodes) {
    if (state.status[node.id] === "unlocked" || state.status[node.id] === "discovered") visible.add(node.id);
  }
  const names = locationNames(graph).map(({ node, name, alias }) => {
    const full = compactPlace(name);
    const numericAlias = full.match(/^\d+([\u3400-\u9fff]{2,})$/)?.[1];
    return { node, alias, full, short: compactPlace(shortName(name)), numericAlias };
  });
  const known = names.filter(row => visible.has(row.node.id));
  function unique(rows: typeof names): PlaceMatch {
    return new Set(rows.map(row => row.node.id)).size > 1 ? "ambiguous" : rows[0]?.node ?? null;
  }
  function find(raw: string, travel = false): PlaceMatch {
    const query = compactPlace(raw);
    if (!query) return null;
    const exact = unique(names.filter(row => !row.alias && query === row.full)) ??
      unique(names.filter(row => query === row.short || query === row.full));
    if (exact) return exact;
    if (travel && query.startsWith("外面的"))
      return unique(names.filter(row => !row.alias && row.full === query.slice(3)));
    if (/^[\u3400-\u9fff]{2}$/.test(query)) {
      const heads = known.filter(row => row.full.endsWith(query));
      const supported = heads.filter(row => {
        const prefix = row.full.slice(0, -2);
        if (query === "房間") {
          return travel && /^\d+$/.test(prefix) && known.some(other => !other.alias &&
            other.node.id !== row.node.id && other.full.match(/^\d+/)?.[0] === prefix);
        }
        return /^\d+$/.test(prefix) || (travel && /^(?:[a-z0-9一二三四五六七八九十兩]+樓|地下|東|西|南|北)$/.test(prefix));
      });
      if ((travel || supported.length) && unique(heads) === "ambiguous") return "ambiguous";
      if (!supported.length && query !== "房間" && names.some(row => !visible.has(row.node.id) && row.numericAlias === query))
        return "ambiguous";
      return unique(supported);
    }
    const numeric = unique(names.filter(row => row.numericAlias === query));
    if (numeric || !travel) return numeric;
    if (!/^[\u3400-\u9fff]{3,}$|^[a-z]{4,}$/.test(query)) return null;
    return unique(known.filter(row => row.full.split(/[\s的之、與和及/:()[\]–—-]+/).includes(query) ||
      (/^[\u3400-\u9fff]/.test(query) && row.full.endsWith(query))));
  }
  function similar(verb: string, query: string): PlaceMatch {
    const latin = /^[a-z]{3,}$/.test(query);
    const typo = verb === "前往" && /^[\u3400-\u9fff]{2,}$/.test(query) && !/[嗎呢呀吧]$/.test(query);
    if (!latin && !typo) return null;
    return unique(known.filter(({ alias, full }) => !alias && (latin
      ? full.split(" ").some(word => word.startsWith(query))
      : full.length === query.length && full[0] === query[0] &&
        Array.from(query).filter((character, index) => full[index] !== character).length === 1)));
  }
  /** 「電梯鑰匙」 names the lift: is it about a place other than this one? */
  const mentionsOther = (text: string, here: LocationNode) => names.some(({ node, full, short, numericAlias }) =>
    node.id !== here.id && [full, short, numericAlias].some((name) => !!name && name.length >= 2 && compactPlace(text).includes(name)));
  return { find, similar, mentionsOther };
}
const outside = /^(?:go outside|leave (?:this|the) (?:room|map|building)|(?:走到|前往|去|走去|走出|離開)(?:外面|室外|街上|這裡|這裏|此地|地圖)|出去)$/i;

export function classifyMovement(
  raw: string, graph: LocationGraph | null, state: LocationState | null, origin: string | null,
  skill?: string | null, moveToNodeId?: unknown, teammates: readonly { id: string; name: string }[] = [],
): Movement {
  const text = stripSpeech(raw).trim().replace(/[。.!！]+$/, "");
  const search = searchSkill.test(skill ?? "") || searchVerb.test(text);
  const local: Movement = { kind: "local", search };
  const declined: Movement = { kind: "declined" };
  if (!graph || !state) return moveToNodeId === undefined ? local : declined;
  const exits = computeExits(graph, state, origin);
  if (moveToNodeId !== undefined) {
    const node = exits.open.find(n => n.id === moveToNodeId);
    return node && !skill ? { kind: "walk", node, pure: true } : declined;
  }
  function enter(match: PlaceMatch, searching: boolean, pure: boolean): Movement {
    if (!match || match === "ambiguous") return declined;
    if (match.id === origin) return searching ? { kind: "local", search: true } : declined;
    if (exits.open.some(n => n.id === match.id))
      return searching ? { kind: "searchAt", node: match } : { kind: "walk", node: match, pure };
    if (exits.locked.some(n => n.id === match.id))
      return { kind: "declined", wall: { kind: "soft_wall", node: match } };
    if (state!.status[match.id] === "unlocked")
      return { kind: "declined", wall: { kind: "blocked_path", node: match, blocker: null } };
    return declined;
  }
  if (skill && !searchSkill.test(skill)) return local;
  if (/[?？「」『』“”"＂]/.test(raw)) return local;
  const { find, similar, mentionsOther } = typedPlaces(graph, state, origin, exits);
  const bare = find(text);
  if (bare) return enter(bare, !!skill, !skill);

  const command = normalizePlace(text).replace(movementSubject, "").replace(movementModifier, "").replace(movementModifier, "");
  const clauses = command.split(/[,;。!]|然後|接著/).map(clause => clause.trim());
  let first = clauses[0];
  if (!first) return local;
  const more = clauses.slice(1).filter(Boolean);
  if (more.length && leadIn.test(first)) {
    // Only when what follows really is a journey to a known place; otherwise
    // the door or the exit is the action itself and is judged below as before.
    const onward = classifyMovement(more.map((c) => c.replace(purposeLead, "")).join("，"), graph, state, origin, skill, undefined, teammates);
    if (onward.kind === "walk" || onward.kind === "searchAt" || (onward.kind === "declined" && onward.wall)) return onward;
  }
  const follow = first.match(/^(?:去找(.+?)會合|跟著(.+)|follow\s+(.+))$/i);
  if (follow) {
    if (more.length) return declined;
    const name = (follow[1] ?? follow[2] ?? follow[3]).trim();
    const allies = teammates.filter(c => normalizePlace(c.name) === normalizePlace(name));
    if (allies.length !== 1) return declined;
    const at = positionOf(state, allies[0].id, graph);
    if (at === origin) return local;
    const dest = exits.open.find(n => n.id === at);
    return dest ? { kind: "walk", node: dest, pure: !skill } : declined;
  }
  function remoteSearch(clause: string): Movement | null {
    const target = clause.match(/^(?:搜查|偵查|search\b)(\s*)(.+)$/);
    if (!target) return null;
    const named = find(target[2]);
    if (named) return more.length ? declined : enter(named, true, false);
    if (target[1] || /(?:室|廳|通道|走廊|樓|房|room)$/.test(target[2])) return declined;
    return null;
  }

  const source = first.match(/^(?:從|由)(.+?)(?=前往|走到|去)/);
  if (source) {
    const start = find(source[1]);
    if (!start || start === "ambiguous" || start.id !== origin) return local;
    first = first.slice(source[0].length);
  }
  first = first.replace(/^推開(?:木|大|房)?門(?=進)/, "");
  const toward = first.match(/^(?:往|向|朝)(.+?)(?:走|跑|行|衝)去$/);
  if (toward) first = "往" + toward[1];
  if (/^(?:回想|回答|回頭|到處|到底|進行|去年)/.test(first)) return local;
  const verb = motion.exec(first)?.[0].trim();
  if (!verb) {
    if (outside.test(first)) return more.length ? declined : { kind: "leaveMap" };
    const direct = remoteSearch(first);
    if (direct) return direct;
    return skill && /^[^\s]{1,20}(?:室|廳|通道|走廊|樓|房)$/.test(first) ? declined : local;
  }
  const object = first.slice(verb.length).trim();
  if (!object) return outside.test(first) && !more.length ? { kind: "leaveMap" } : local;
  const approach = /^(?:走近|行近|行埋|靠近|approach)(?: the)?$/.test(verb);
  let match = find(object, !approach);
  if (!match && !approach && /(?:去|往|到|to)$/.test(verb)) {
    const subSearch = remoteSearch(object);
    if (subSearch) return subSearch;
  }
  const tails = more.filter(clause => {
    const warning = caution.exec(clause);
    return !warning || (!!warning[1] && !find(warning[1], true));
  });
  if (tails.length > 1) return declined;
  let tail = tails[0]?.replace(purposeLead, "") ?? "";
  if (tails.length && !tail) return declined;
  if (!match && !tails.length) {
    for (let split = Math.min(object.length - 1, 80); split > 0; split--) {
      if (/[a-z0-9]/.test(object[split - 1]) && /[a-z0-9]/.test(object[split])) continue;
      const rest = object.slice(split).trim().replace(purposeLead, "");
      if (!casualTail.test(rest) && !searchTail.test(rest) && !looksAt(rest)) continue;
      const place = find(object.slice(0, split), !approach);
      if (place) {
        match = place;
        tail = rest;
        break;
      }
    }
  }
  if (match) {
    const action = searchTail.exec(tail);
    if (action?.[1]) {
      const there = find(action[1], true);
      if (there ? there === "ambiguous" || match === "ambiguous" || there.id !== match.id : !searchObject.test(action[1]) &&
          (match === "ambiguous" || !oneThing(action[1]) || mentionsOther(action[1], match)))
        return declined;
    }
    const looked = action ? null : looksAt(tail);
    if (looked) {
      const there = find(looked, true);
      if (match === "ambiguous" || (there ? there === "ambiguous" || there.id !== match.id : mentionsOther(looked, match))) return declined;
      // Already there: looking is an ordinary action here, not a failed journey.
      if (match.id === origin) return local;
      return enter(match, !!skill, false);
    }
    if (tail && !action && !casualTail.test(tail)) return declined;
    return enter(match, !!action || !!skill, !skill && !action);
  }
  if (approach) return local;
  if (outside.test(first)) return tail ? declined : { kind: "leaveMap" };
  if (/^(?:問|搜查|搜尋|搜索|偵查|調查|檢查|查看|翻找|探索|觀察)/.test(object)) return local;
  if (tails.length || /或|定係|以及|再去|\bor\b/.test(object)) return declined;
  if (/^(?:回|返|到|進|入|出|上|落|下|搭|坐|乘|take|ride)$/.test(verb)) return local;
  if (skill || searchVerb.test(object)) return declined;
  if (/^(?:那裡|那裏|那邊|there)$/.test(object)) return { kind: "unresolvedTravel" };
  if (!/^(?:去|前往|go to|head to)$/.test(verb)) return local;
  const near = object.match(/^[\u3400-\u9fff]{1,6}旁的([\u3400-\u9fff]{2,})$/);
  const candidate = near ? find(near[1]) : similar(verb, object);
  if (candidate === "ambiguous" || (candidate && !exits.open.some(node => node.id === candidate.id))) return declined;
  return candidate || /^(?:房間|樓層|[東南西北]角)$/.test(object) ? { kind: "unresolvedTravel" } : local;
}

export function resolveMoveTarget(name: string, graph: LocationGraph, state: LocationState, origin?: string | null): LocationNode | null {
  const q = normalizePlace(name);
  if (/^(?:none|null|no|n\/a|undefined|無|否|原地|不移動|-)$/i.test(q) ||
      !(/[\u3400-\u9fff].*[\u3400-\u9fff]/.test(q) || (/^[\x20-\x7e]+$/.test(q) && q.replace(/[^a-z0-9]/gi, "").length >= 4))) return null;
  const match = matchPlace(q, graph, true);
  return match && match !== "ambiguous" && computeExits(graph, state, origin).open.some(n => n.id === match.id) ? match : null;
}

// Legacy callers cannot authorize travel after resolution.
export function proposedDestination(_movement: Movement, _proposal: string | null | undefined, _graph: LocationGraph | null,
  _state: LocationState | null, _origin: string | null): LocationNode | null {
  return null;
}

export function permitsEvidence(movement: Movement, passed: boolean, arrived: string | null): boolean {
  return passed && (movement.kind === "local" || (movement.kind === "searchAt" && movement.node.id === arrived));
}

// ── Choice ↔ scene binding ────────────────────────────────────────────────────
// A suggested choice may legitimately name a place OTHER than the acting
// character's own node — but ONLY as a travel destination. "Go to the living
// room" is fine; "examine the sofa in the living room" is not, because the
// character is not there and cannot perceive or touch anything in it.
//
// The old reachability-only check could not tell those apart, and in `free`
// travel mode computeExits() reports EVERY unlocked node as an exit — so the
// forbidden list was almost empty and choices describing another player's room
// sailed through. That is what made split-party players receive each other's
// options.

/** What a choice's location reference means for the character it is offered to. */
export type ChoiceLocationVerdict =
  /** References no place other than the actor's own node — safe as written. */
  | { kind: "ok" }
  /** A movement to a place the actor can actually reach this turn. */
  | { kind: "move"; node: LocationNode }
  /** Acting at / perceiving a place the actor is not in, or an unreachable or
   *  unknown place. Must not be offered. */
  | { kind: "reject"; node: LocationNode | null };

/**
 * Classify a choice body against the node the choice is FOR.
 * `forNode` = where the character receiving this choice actually stands.
 */
export function classifyChoiceLocation(
  body: string,
  graph: LocationGraph,
  state: LocationState,
  forNode: string | null | undefined,
): ChoiceLocationVerdict {
  const origin = forNode ?? state.current;
  const mentioned = matchPlace(body, graph);
  if (mentioned === "ambiguous") return { kind: "reject", node: null };
  const movement = classifyMovement(body, graph, state, origin);
  if (movement.kind === "walk" && (!mentioned || mentioned.id === movement.node.id))
    return { kind: "move", node: movement.node };
  if (movement.kind !== "local" || (mentioned && mentioned.id !== origin)) return { kind: "reject", node: mentioned };
  return { kind: "ok" };
}

/** The canonical, always-resolvable movement phrasing for a node. Every movement
 *  choice is rewritten to this so clicking it is guaranteed to move the
 *  character — independent of which verb the GM happened to use, and immune to
 *  the bare-name residue guard that silently swallowed 「行近X，仔細觀察」. */
export function canonicalMoveChoice(node: LocationNode): string {
  return `前往${node.name.trim()}`;
}

// Does a clue's 取得方式 (how) describe a plain SEARCH (so a generic search of
// the room reveals it), vs a specific action like breaking/prying something? An
// empty how means "just search here".
const HOW_SEARCH_RE = /^(?:搜查|搜索|調查|檢查|偵查|翻找|探索|search|investigate|inspect)(?:現場|房間|此處|這裡| the room)?$/i;
function howIsGenericSearch(how?: string): boolean {
  const h = (how ?? "").trim();
  return h === "" || HOW_SEARCH_RE.test(h);
}

// ── Clue objects ─────────────────────────────────────────────────────────────
// Reading the wording itself — a 取得方式, and the player's sentence — lives in
// clue-way.ts. Here it meets the map: what is found, who is present, the round.

/** The thing a clue's 取得方式 acts on, e.g. 撿起湖邊的殘頁 → 殘頁. "" if none. */
export function clueObject(how: string): string {
  return clueWays(how)[0]?.object ?? "";
}

/** What is needed to judge whether a clue can be had right now. */
export interface ClueContext {
  round: number;
  progress: ObjectiveProgressLike;
  roster?: NpcRef[];
  /** NPC refs standing at the actor's node. */
  npcsHere?: string[];
  /** The players' investigators: handing something to one of them is not
   *  handing it to an NPC. */
  party?: string[];
}

/** The roster NPC a 取得方式 gets the thing from. */
function clueHolder(e: EvidenceDef, roster: NpcRef[]): NpcRef | undefined {
  return roster.filter((n) => n.name && e.how.includes(n.name)).sort((a, b) => b.name.length - a.name.length)[0];
}

const isHere = (n: NpcRef, ctx: ClueContext) => {
  const key = npcStateKey(n.name, ctx.roster ?? []);
  return (ctx.npcsHere ?? []).some((ref) => npcStateKey(ref, ctx.roster ?? []) === key);
};

/** Is this one way open right now: its round has come, the person it needs is
 *  here (or gone), and what it shows them has been found? */
function wayOpen(way: ClueWay, e: EvidenceDef, graph: LocationGraph, state: LocationState, ctx: ClueContext): boolean {
  if (way.fromRound > ctx.round) return false;
  if (way.show && graph.nodes.some((n) => n.evidence.some((x) => x.id !== e.id && x.name.includes(way.show) && !state.evidence_found.includes(x.id)))) return false;
  if (!ctx.npcsHere) return true;
  const holder = clueHolder(e, ctx.roster ?? []);
  if (!holder) return true;
  if (way.whileAway) return !isHere(holder, ctx);
  if (way.kind !== "ask") return true;
  const key = npcStateKey(holder.name, ctx.roster ?? []);
  const placed = graph.npc_placements.some((p) => npcStateKey(p.npc, ctx.roster ?? []) === key) || !!moveInForce(state, key, -1, ctx.round);
  return !placed || isHere(holder, ctx);
}

const openWays = (e: EvidenceDef, graph: LocationGraph, state: LocationState, ctx?: ClueContext): ClueWay[] =>
  clueWays(e.how).filter((w) => !ctx || wayOpen(w, e, graph, state, ctx));

/** Can this clue be obtained at all right now? No while its own `when` is
 *  unmet, nor while every way to it is closed. */
export function clueAvailable(e: EvidenceDef, graph: LocationGraph, state: LocationState, ctx?: ClueContext): boolean {
  if (!ctx) return !e.when?.length;
  if (e.when?.length && !condSatisfied(e.when, state, graph, ctx.round, ctx.progress)) return false;
  return !clueWays(e.how).length || openWays(e, graph, state, ctx).length > 0;
}

/** The one clue here whose 取得方式 this action carries out, and whether that
 *  takes force (prying a safe is never free). Conservative — a refusal, a
 *  question, or an object shared by two unfound clues matches nothing. */
function clueDone(
  actionText: string,
  graph: LocationGraph,
  state: LocationState,
  atNode: string | null | undefined,
  ctx?: ClueContext,
): { clue: EvidenceDef; force: boolean } | null {
  const node = graph.nodes.find((n) => n.id === atNode);
  if (!node || !actionText.trim()) return null;
  const said = playerWords(actionText);
  if (!said.clauses.length) return null;
  const roster = ctx?.roster ?? [];
  const held = graph.nodes.flatMap((n) => n.evidence).filter((e) => state.evidence_found.includes(e.id))
    .flatMap((e) => [e.name, e.name.split(/[的之]/).pop()!]);
  let best: { clue: EvidenceDef; way: ClueWay; score: number }[] = [];
  for (const clue of node.evidence) {
    if (state.evidence_found.includes(clue.id)) continue;
    const holder = clueHolder(clue, roster);
    const who: People = {
      holder: holder?.name ?? "",
      others: [...roster.filter((n) => n !== holder).map((n) => n.name), ...(ctx?.party ?? [])].filter(Boolean),
      holderAlone: !!holder && !!ctx && isHere(holder, ctx) && new Set((ctx.npcsHere ?? []).map((r) => npcStateKey(r, roster))).size === 1,
    };
    const ways = clueWays(clue.how);
    // Known from somebody who has since left: the thing may be called by name.
    const itemName = ways.some((w) => w.kind === "ask") ? ways.find((w) => w.kind === "ask")!.object : "";
    const scored = ways.map((way) => ({
      clue, way,
      score: Math.max(wayScore(way, said, who, held, itemName),
        way.whileAway && itemName ? wayScore({ ...way, object: itemName }, said, who, held) : 0),
    })).filter((x) => x.score > 0 && (!ctx || wayOpen(x.way, clue, graph, state, ctx)));
    // 「用密碼打開」 is not prying it open, even though the safe is the same.
    const other = ways.some((w) => w.tool && said.whole.includes(w.tool));
    const top = scored.filter((x) => !(other && x.way.force)).sort((a, b) => b.score - a.score || Number(a.way.force) - Number(b.way.force))[0];
    if (top) best.push(top);
  }
  const score = Math.max(0, ...best.map((x) => x.score));
  best = best.filter((x) => x.score === score);
  if (best.length !== 1 || !clueAvailable(best[0].clue, graph, state, ctx)) return null;
  return { clue: best[0].clue, force: best[0].way.force };
}

/** Clues whose 取得方式 this action PERFORMS. Those need no dice — except by
 *  force, which counts only once a check has been passed. */
export function performedClues(
  actionText: string,
  graph: LocationGraph,
  state: LocationState,
  atNode: string | null | undefined,
  ctx?: ClueContext,
  passedCheck = false,
): EvidenceDef[] {
  const done = clueDone(actionText, graph, state, atNode, ctx);
  return done && (!done.force || passedCheck) ? [done.clue] : [];
}

/** This action tries to pry something open: it has to be rolled for. */
export function needsForce(
  actionText: string, graph: LocationGraph, state: LocationState, atNode: string | null | undefined, ctx?: ClueContext,
): boolean {
  return clueDone(actionText, graph, state, atNode, ctx)?.force === true;
}

// ── Hand-overs the story itself brings about ─────────────────────────────────
// Players say things no matcher will ever cover (「我把那張舊卡遞給婆婆」). The GM
// understands them and used to narrate the receipt changing hands — while the
// bag stayed empty. So the server tells it which clues can change hands this
// turn, it reports the ones its narration really gave, and the server decides.

export interface Obtainable { clue: EvidenceDef; how: string; from: string | null }

/** What may be obtained at this node this turn. `forced` = a check was passed. */
export function obtainableNow(
  graph: LocationGraph, state: LocationState, atNode: string | null | undefined, ctx: ClueContext,
  actionText: string, forced: boolean,
): Obtainable[] {
  const node = graph.nodes.find((n) => n.id === atNode);
  return (node?.evidence ?? []).filter((e) => !state.evidence_found.includes(e.id) && clueAvailable(e, graph, state, ctx)).flatMap((clue) => {
    const ways = openWays(clue, graph, state, ctx).filter((w) => !w.force || forced)
      .filter((w) => !w.tool || actionText.includes(w.tool));
    if (!ways.length) return [];
    const holder = ways[0].kind === "ask" ? clueHolder(clue, ctx.roster ?? []) : undefined;
    return [{ clue, how: ways.map((w) => w.text).join("；或"), from: holder && isHere(holder, ctx) ? holder.name : null }];
  });
}

/** Turn the GM's report into clues to award. It names them by id (or exact
 *  name); everything else is refused and says why. Somebody handing a thing over
 *  is taken at its word — the creator's conditions are already met. A thing
 *  simply lying here must be one the story has shown or a passed check found,
 *  and the player must have been dealing with it. */
export function acceptObtained(
  reported: string[], offered: Obtainable[], state: LocationState, actionText: string, passedCheck: boolean,
): { accepted: EvidenceDef[]; refused: string[] } {
  const accepted: EvidenceDef[] = [], refused: string[] = [];
  const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
  const said = playerWords(actionText).whole;
  for (const raw of Array.from(new Set(reported.map(norm)))) {
    const o = offered.find((x) => norm(x.clue.id) === raw) ?? offered.find((x) => norm(x.clue.name) === raw);
    if (!o) { refused.push(`${raw}:not-offered`); continue; }
    if (accepted.includes(o.clue)) continue;
    if (!o.from) {
      const words = [...clueWays(o.clue.how).map((w) => w.object), ...nameWords(o.clue.name)];
      if (!passedCheck && !words.some((w) => namesObject(said, w))) { refused.push(`${raw}:not-what-the-player-did`); continue; }
      if (!passedCheck && !state.clues_shown.includes(o.clue.id)) { refused.push(`${raw}:never-shown`); continue; }
    }
    if (accepted.length >= 2) { refused.push(`${raw}:too-many`); continue; }
    accepted.push(o.clue);
  }
  return { accepted, refused };
}

// ── What the players can SEE of a clue ───────────────────────────────────────
// Three different facts used to be one: the clue exists (GM-internal), its
// object is physically in the room (visible), and what it says (earned). Mixing
// them made the GM hide the page while a button said 「撿起殘頁」.

/** Inside, under or behind something, or only found by looking for it: the
 *  object is NOT in plain sight and must never be volunteered. */
const CLUE_HIDDEN_RE = /(?:地板|床|毯|枕|石|櫃|土)下|找到|找出|搜出|尋找|發現|得知|(?:裡|裏|內|底下|下面|背後|夾層|暗格|縫隙)面?的/;
const CLUE_SPOT_RE = /[底下後裡內旁]$/;

interface ClueSight { id: string; object: string; phrase: string; spot: boolean }

function clueSight(e: EvidenceDef): ClueSight | null {
  // Only a thing that simply lies there: not one in somebody's possession, and
  // not one that has to be dug out first.
  const way = clueWays(e.how)[0];
  if (!way || way.kind === "ask" || !way.object || !way.phrase || way.phrase.length > 20 || CLUE_HIDDEN_RE.test(way.text)) return null;
  return { id: e.id, object: way.object, phrase: way.phrase, spot: CLUE_SPOT_RE.test(way.object) };
}

/** Has this text shown the clue's object? Something in a person's hands counts
 *  only when named properly: any other 「收據」 is not her receipt. */
function showsClue(text: string, e: EvidenceDef): boolean {
  return clueWays(e.how).some((w) => w.kind === "ask"
    ? text.includes(w.object) && w.object.length >= 3 || text.includes(e.name)
    : namesObject(text, w.object));
}

/** Clue objects standing in plain sight at a node that its story has not shown
 *  yet. Skips something carried by a roster NPC who is not here, and a clue
 *  whose "object" is an NPC (「接待前來敲門的郭一諾」): where people are is decided
 *  by their placement, never by the scenery. */
export function undescribedSights(
  graph: LocationGraph,
  state: LocationState,
  nodeId: string | null | undefined,
  npcRoster: NpcRef[] = [],
  npcsHere: string[] = [],
): ClueSight[] {
  // Something still out of reach (`when` unmet) is not volunteered as scenery.
  // No round/objective context here, so any gate at all counts as unmet.
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return [];
  const here = new Set(npcsHere.map((ref) => npcDisplayName(ref, npcRoster)));
  return node.evidence
    .filter((e) => !e.when?.length && !state.evidence_found.includes(e.id) && !state.clues_shown.includes(e.id))
    .map(clueSight)
    .filter((s): s is ClueSight => !!s && !npcRoster.some((n) => n.name && s.phrase.includes(n.name) && (!here.has(n.name) || s.phrase.endsWith(n.name))));
}

/** Record which clue objects at this node the text has now shown. */
export function markCluesShown(graph: LocationGraph, state: LocationState, nodeId: string | null | undefined, text: string): void {
  const node = graph.nodes.find((n) => n.id === nodeId);
  for (const e of node?.evidence ?? []) {
    if (!state.clues_shown.includes(e.id) && showsClue(text, e)) state.clues_shown.push(e.id);
  }
}

/** The guarantee behind the prompt: after the GM has narrated a scene, name
 *  whatever visible object it left out. Returns "" when nothing is missing, and
 *  marks what it names. An object the creator scripted into the first-visit beat
 *  is left alone at first — it may only appear as that plays out. */
export function describeMissedSights(
  graph: LocationGraph,
  state: LocationState,
  nodeId: string | null | undefined,
  currentRound: number,
  narration: string,
  npcRoster: NpcRef[] = [],
  npcsHere: string[] = [],
): string {
  markCluesShown(graph, state, nodeId, narration);
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return "";
  // Give the GM two turns to play a scripted appearance out first.
  const playingOut = currentRound < (state.entered_round[node.id] ?? 0) + 2;
  const missed = undescribedSights(graph, state, nodeId, npcRoster, npcsHere)
    .filter((s) => !(playingOut && namesObject(node.on_enter, s.object) && !namesObject(node.desc, s.object)))
    .slice(0, 3);
  if (!missed.length) return "";
  for (const s of missed) state.clues_shown.push(s.id);
  const things = missed.filter((s) => !s.spot).map((s) => s.phrase);
  const spots = missed.filter((s) => s.spot).map((s) => s.phrase);
  return [
    things.length ? `視線所及，還有${things.length > 1 ? `${things.slice(0, -1).join("、")}，以及${things[things.length - 1]}` : things[0]}。` : "",
    spots.length ? `${spots.join("、")}還沒有人看過。` : "",
  ].join("");
}

/** Objects a suggested action must not name: an unfound clue in THIS room that
 *  its story has not shown, or one from another room the text never mentioned.
 *  Per room, because 「告示」 at the gate says nothing about the notice on the
 *  aquarium door. */
export function unshownClueObjects(
  graph: LocationGraph,
  state: LocationState,
  nodeId: string | null | undefined,
  shownText: string,
  ctx?: ClueContext,
): string[] {
  // Shown but out of reach (behind the glass) is not a button either.
  const known = (e: EvidenceDef) => state.evidence_found.includes(e.id) ||
    (state.clues_shown.includes(e.id) && clueAvailable(e, graph, state, ctx));
  const objectsOf = (e: EvidenceDef) => clueWays(e.how).map((w) => w.object).filter(Boolean);
  const here = graph.nodes.find((n) => n.id === nodeId)?.evidence ?? [];
  const elsewhere = graph.nodes.filter((n) => n.id !== nodeId).flatMap((n) => n.evidence).filter((e) => !state.evidence_found.includes(e.id));
  const visibleHere = here.filter(known).flatMap(objectsOf);
  const objects = [
    ...here.filter((e) => !known(e)).flatMap(objectsOf),
    ...elsewhere.flatMap(objectsOf).filter((obj) => !namesObject(shownText, obj)),
  ];
  // What the thing IS, not only where it lies: 「拿出宵夜收據換門卡」 told the
  // player about a card nobody had mentioned. Words of anything already found or
  // read in the story stay free to use. Having seen the safe is not knowing what
  // is in it: a clue that was shown makes its OBJECT familiar, never its name.
  const familiar = [shownText, ...graph.nodes.flatMap((n) => n.evidence).flatMap((e) =>
    state.evidence_found.includes(e.id) ? [e.name] : state.clues_shown.includes(e.id) ? objectsOf(e) : [])].join("\n");
  const names = [...here, ...elsewhere].filter((e) => !state.evidence_found.includes(e.id))
    .flatMap((e) => nameWords(e.name)).filter((w) => !familiar.includes(w));
  return Array.from(new Set([...objects, ...names].filter((obj) => obj && !visibleHere.some((v) => v.includes(obj)))));
}

// ── Pursuit ──────────────────────────────────────────────────────────────────

/** Rounds between the investigator leaving and a chaser arriving: they get one
 *  full turn in the new place before it is on them. */
const CHASE_ROUNDS = 2;

/** An investigator just walked away to `to`. The NPCs in `standingThere` — who
 *  shared the place they left, listed BEFORE the move, because arriving somewhere
 *  can itself flip the creator's schedule — set off after them if their chase
 *  setting allows it. `modeOf` returns "none" for an
 *  NPC that is dead, calm or told to stay. Returns the refs that set off. */
export function startChases(
  state: LocationState,
  standingThere: string[],
  to: string,
  currentRound: number,
  roster: NpcRef[],
  modeOf: (ref: string) => "none" | "once" | "always",
): string[] {
  const off: string[] = [];
  for (const ref of standingThere) {
    const mode = modeOf(ref);
    if (mode === "none") continue;
    const key = npcStateKey(ref, roster);
    const used = state.npc_chases[key]?.used ?? 0;
    if (mode === "once" && used >= 1) continue;
    state.npc_chases[key] = { to, due: currentRound + CHASE_ROUNDS, used: used + 1 };
    off.push(ref);
  }
  return off;
}

/** Bring in every chaser whose arrival round has come. Uses npc_moves, so a
 *  later change in the creator's own schedule still takes the NPC back. */
export function arriveChasers(
  graph: LocationGraph,
  state: LocationState,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike,
  roster: NpcRef[],
  isDead: (key: string) => boolean = () => false,
): { npc: string; at: string }[] {
  const arrived: { npc: string; at: string }[] = [];
  const rowsByNpc = placementRowsByNpc(graph, roster);
  for (const [key, chase] of Object.entries(state.npc_chases)) {
    if (chase.to === null || chase.due === null || chase.due > currentRound) continue;
    const rows = rowsByNpc.get(key);
    if (rows && !isDead(key)) {
      state.npc_moves[key] = { at: chase.to, row: lastSatisfiedRow(rows, graph, state, currentRound, objectiveProgress) };
      arrived.push({ npc: graph.npc_placements[rows[0]].npc, at: chase.to });
    }
    state.npc_chases[key] = { to: null, due: null, used: chase.used };
  }
  return arrived;
}

/**
 * Evidence to award at the current location for a successful action. A clue is
 * awarded when the action MATCHES it — either it names the clue / performs its
 * 取得方式 (so "破壞電腦" yields the break-the-computer clue), or, when the action
 * is a generic search, the clue is search-obtainable (its 取得方式 is a search or
 * is unspecified). Action-specific clues are therefore NOT handed out by plain
 * searching. `isSearch` = the action reads like a search.
 */
export function matchEvidence(
  actionText: string,
  graph: LocationGraph,
  state: LocationState,
  isSearch: boolean,
  atNode?: string | null,
  ctx?: ClueContext,
): EvidenceDef[] {
  const scene = atNode ?? state.current;
  if (!scene) return [];
  const node = graph.nodes.find((n) => n.id === scene);
  if (!node) return [];
  const unfound = node.evidence.filter((e) => !state.evidence_found.includes(e.id) && clueAvailable(e, graph, state, ctx));
  if (unfound.length === 0) return [];
  const a = playerWords(actionText).clauses
    .filter(c => !c.question && !/問.*(?:是否|有沒有)/.test(c.text)).map(c => c.text).join(" ").toLowerCase();
  const specific = unfound.filter(e => mentionScore(a, e.name) > 0 ||
    (!!e.how && !howIsGenericSearch(e.how) && clueWays(e.how).some(w => a.includes(w.text.toLowerCase()))));
  return specific.length ? specific : isSearch ? unfound.filter(e => howIsGenericSearch(e.how)).slice(0, 1) : [];
}

// ── Server-composed choices (split-party) ─────────────────────────────────────
// When the NEXT actor stands in a DIFFERENT scene than the one just narrated,
// the GM is a bad choice-writer for it (it never saw that scene, and feeding it
// the scene's secrets would leak them into the wrong narration). So the SERVER
// composes that actor's 3 suggested choices from their own node's data —
// creator-authored words only, never generated: an investigation (the first
// unfound clue's 取得方式 when present), a placed NPC to engage, an open exit
// to move to, backfilled with the same generic trio sanitizeChoices uses.

// Last-resort generic lines. Deliberately physical rather than abstract —
// "留神細聽" is true in every room of every scenario and reads as filler;
// something the character DOES with a surface still gives the player an image.
const COMPOSE_FALLBACKS = ["[偵查] 翻找角落的雜物", "[聆聽] 貼著牆聽動靜", "[潛行] 貼著暗處挪動"];

/** Split open exits into never-reached vs already-seen. `state.visited` is
 *  SHARED party knowledge (first visit by anyone counts), which is the right
 *  scope here: a place a teammate already cleared is not a new lead.
 *
 *  Used to bias every movement suggestion toward unexplored ground — otherwise
 *  suggestions favour whatever exit happens to sit first in the graph, which is
 *  usually the way the party just came from. */
export function partitionExitsByNovelty(
  open: LocationNode[],
  state: LocationState
): { fresh: LocationNode[]; seen: LocationNode[] } {
  const visited = new Set(state.visited);
  return {
    fresh: open.filter((n) => !visited.has(n.id)),
    seen: open.filter((n) => visited.has(n.id)),
  };
}

/**
 * Scene-derived suggestions, best first — used BOTH as the deterministic floor
 * when the AI produced nothing usable, and as sanitizeChoices' backfill pool.
 *
 * Every entry names something that actually exists at this node (a clue the
 * creator wrote a 取得方式 for, an NPC standing here, a clue already found), so
 * even the fallback path says something about THIS place. Generic lines are
 * appended only to reach the required count.
 */
export function composeSceneChoices(
  graph: LocationGraph,
  state: LocationState,
  nodeId: string,
  currentRound: number,
  objectiveProgress: ObjectiveProgressLike = {},
  npcRoster: NpcRef[] = [],
  npcAlive?: (ref: string) => boolean,
  count: number = 2,
  npcStates: Record<string, NpcAnchorLike> = {},
): string[] {
  const node = graph.nodes.find((n) => n.id === nodeId);
  const out: string[] = [];
  const clip = (t: string) => (t.length > 20 ? t.slice(0, 20) + "…" : t);

  // 1. Investigate — the creator's own 取得方式 for EVERY clue still hidden
  //    here, not just the first: two unsearched clues means two real options.
  //    Only once the story has shown its object (see clues_shown), and never one
  //    whose wording needs somebody who is somewhere else right now, or is
  //    itself about meeting somebody.
  const notHere = npcRoster.filter((n) => {
    const p = resolveNpcPresence(graph, state, currentRound, objectiveProgress, n.id ?? n.name, npcRoster, npcStates);
    return p.kind === "offstage" || (p.kind === "at" && p.node !== nodeId);
  });
  const ctx: ClueContext = {
    round: currentRound, progress: objectiveProgress, roster: npcRoster,
    npcsHere: evaluateNpcPlacements(graph, state, currentRound, objectiveProgress, nodeId, npcRoster),
  };
  for (const e of node?.evidence ?? []) {
    if (state.evidence_found.includes(e.id) || !state.clues_shown.includes(e.id) || !clueAvailable(e, graph, state, ctx)) continue;
    // One way that is open now, never the whole 「…，或…」.
    const way = openWays(e, graph, state, ctx).find((w) => !w.tool);
    if (!way) continue;
    const how = way.showText || way.text;
    if (notHere.some((n) => n.name && how.includes(n.name)) || npcRoster.some((n) => n.name && how.endsWith(n.name))) continue;
    out.push(way.kind === "touch" && !way.force ? `[偵查] ${clip(how)}` : clip(how));
  }

  // 2. Engage — an NPC present at this node (placed or anchored, and still alive).
  const npcHere = npcsPresentAt(graph, state, currentRound, objectiveProgress, nodeId, npcRoster, npcStates)
    .filter((ref) => (npcAlive ? npcAlive(ref) : true));
  for (const ref of npcHere) out.push(`與${npcDisplayName(ref, npcRoster)}交談`);

  // 3. Re-examine something already found HERE. Weaker than a fresh lead, but
  //    it still names a real object from this scene rather than nothing.
  for (const ev of (node?.evidence ?? []).filter((e) => state.evidence_found.includes(e.id))) {
    if (ev.name?.trim()) out.push(`[偵查] 再看一次${clip(ev.name.trim())}`);
  }

  // NO move option. Travel is the player UI's dedicated 移動 button, which
  // lists every reachable place; a suggested 前往 duplicates it and burns a
  // slot. This is the ONE choice path that does not pass through
  // sanitizeChoices (it IS the floor used when sanitizing rejected
  // everything), so the rule has to be enforced right here or it leaks.

  for (const f of COMPOSE_FALLBACKS) {
    if (out.length >= count) break;
    if (!out.includes(f)) out.push(f);
  }
  return out.slice(0, count);
}

// ── GM directive block ────────────────────────────────────────────────────────

export type TravelDirective =
  | { kind: "arrived"; node: LocationNode; firstVisit?: boolean }
  | { kind: "soft_wall"; node: LocationNode }
  /** Edges mode: destination is open, but the way there crosses a locked node
   *  (blocker) — or no physical route exists at all (blocker null). */
  | { kind: "blocked_path"; node: LocationNode; blocker: LocationNode | null }
  | { kind: "refused" }
  | { kind: "off_graph" };

/** Does the player say that THEY go somewhere? Sending somebody else away does
 *  not count: telling the narrator to keep people put there made NPCs who had
 *  been asked to leave refuse more often (4/12 against 7/12 in paired runs). */
export function speaksOfGoing(raw: string): boolean {
  const text = stripSpeech(raw);
  return text.split(/[，,;；。.!！?？]|然後|接著/).some((part) => {
    const clause = normalizePlace(part).replace(movementSubject, "").replace(movementModifier, "").replace(movementModifier, "");
    if (/請|叫|讓|派|拜託|吩咐|告訴|目送|看著|(?:跟|對|向|和).+說/.test(clause)) return false;
    return motion.test(clause) || leadIn.test(clause) || outside.test(clause) ||
      /(?:走|跑|逃|衝|溜|爬|闖|搬)(?:到|進|出|去|向|往|回|上|下)|離開|前往|出門|leave|go (?:to|out|into)/i.test(clause);
  });
}

/** Said right beside the player's own words when they speak of going and the
 *  server did not move them. The narrator otherwise takes 「走進電梯」 at its word and describes the
 *  lift, while the character — clues, people, exits — is still in the old room. */
export function stayedPutNote(actorName: string, place: string, travel: TravelDirective | null, action: string): string | null {
  if (!place || travel?.kind === "arrived" || (!travel && !speaksOfGoing(action))) return null;
  return `POSITION (server-confirmed): ${actorName} did NOT change location this turn. They are still at ${place} from the first sentence to the last. ` +
    `If their words speak of going, leaving or entering somewhere else, show at most the attempt and what keeps them at ${place}; NEVER narrate them arriving at, standing in or looking around any other place, and never say outright that the place they named does not exist. ` +
    `Moving about inside ${place} (to a table, a window, a door) is fine. This is about ${actorName} only: NPCs come and go exactly as the rest of the turn data allows.` +
    (travel?.kind === "refused" ? ` The way they named is not open to them now: say so inside the story, then let them notice one way that IS open, taken only from 可前往.` : "");
}

/** Split-party scene context: who acts this turn and where everyone stands.
 *  Provided by the route; when present the block narrates ONE character's
 *  scene instead of a single party position. */
export interface SceneContext {
  actorName: string;
  actorNode: string | null;
  nextName: string;
  nextNode: string | null;
  whereabouts: Array<{ name: string; node: string | null }>;
  /** Ledger facts that happened AT the actor's node (scene memory) — keeps
   *  physical continuity when turns from other locations interleave. */
  sceneFacts?: string[];
  /** Ledger facts that happened at the NEXT actor's node. Lets the GM write
   *  choices that follow that scene's own story instead of generic filler. */
  nextSceneFacts?: string[];
}

/** Compact per-turn block telling the GM the authoritative location state.
 *  `currentRound` is needed to evaluate NPC placement conditions.
 *  `firedEncounters` are NPC encounter events that fired this turn.
 *  `scene` (split-party): per-character scene framing; omitted = legacy
 *  single-party-position output. */
export function buildLocationBlock(
  graph: LocationGraph,
  state: LocationState,
  travel: TravelDirective | null,
  stuckHint: string | null,
  currentRound: number,
  firedEncounters: NpcEncounter[] = [],
  objectiveProgress: ObjectiveProgressLike = {},
  npcRoster: NpcRef[] = [],
  scene?: SceneContext | null,
  _allowProposal = false,
  npcStates: Record<string, NpcAnchorLike> = {},
): string {
  const sceneNode = scene?.actorNode ?? state.current;
  const current = graph.nodes.find((n) => n.id === sceneNode);
  const nodeName = (id: string | null | undefined): string => {
    if (!id) return "（未知）";
    const node = graph.nodes.find(n => n.id === id);
    return node ? locationLabel(node, graph, state, sceneNode) : "（未知）";
  };
  const lines: string[] = ["LOCATION SYSTEM (server-authoritative — you MUST follow this; you cannot reveal hidden places yourself, and a character's position only changes when a TRAVEL THIS TURN notice from the system confirms it):"];

  if (current) {
    // Region breadcrumb (1404室 › 1404神位) so the GM narrates the right scale.
    const region = current.container ? graph.containers.find((c) => c.id === current.container) : null;
    const crumb = `${region ? `${region.name} › ` : ""}${current.name}`;
    if (scene) {
      lines.push(`SCENE THIS TURN: ${scene.actorName} is at ${crumb}${current.desc ? ` — ${current.desc}` : ""}. Narrate ONLY this location this turn.`);
    } else {
      lines.push(`CURRENT LOCATION: ${crumb}${current.desc ? ` — ${current.desc}` : ""}`);
    }
    const clueCtx: ClueContext = {
      round: currentRound, progress: objectiveProgress, roster: npcRoster,
      npcsHere: evaluateNpcPlacements(graph, state, currentRound, objectiveProgress, current.id, npcRoster),
    };
    const allUnfound = current.evidence.filter((e) => !state.evidence_found.includes(e.id));
    const unfound = allUnfound.filter((e) => clueAvailable(e, graph, state, clueCtx));
    const outOfReach = allUnfound.filter((e) => !unfound.includes(e));
    if (outOfReach.length) {
      lines.push(
        `NOT OBTAINABLE YET (GM-internal — the system refuses these for now): ${outOfReach.map((e) => e.name).join("、")}. If the player tries for one, narrate an in-world reason it is still out of reach; never narrate them getting it.`
      );
    }
    if (unfound.length) {
      lines.push(
        `EVIDENCE OBTAINABLE HERE (GM-internal; do NOT volunteer what any of it says or means — the system awards it): ${unfound
          .map((e) => `${e.name}${e.how ? `（${e.how}）` : ""}`)
          .join("、")}`
      );
      const npcsHere = evaluateNpcPlacements(graph, state, currentRound, objectiveProgress, current.id, npcRoster);
      const sights = undescribedSights(graph, state, current.id, npcRoster, npcsHere);
      if (sights.length) {
        lines.push(
          `THINGS IN PLAIN SIGHT HERE, NOT YET SHOWN: ${sights.map((s) => s.phrase).join("、")}. REQUIRED this turn: name each one physically, using exactly these words, as an ordinary part of the scene (if the FIRST-VISIT BEAT says when something appears, follow that). This is what anyone standing here sees, NOT a clue reveal, so no check is needed. What it says, means or contains stays locked: describe position and appearance only, and never hint to take it.`
        );
      }
    }
  }

  if (scene) {
    // Scene memory: what already physically happened AT this location — the
    // drawer someone opened stays open even if other rooms' turns interleaved.
    if (scene.sceneFacts && scene.sceneFacts.length) {
      lines.push(
        `SCENE HISTORY (things that already happened AT THIS LOCATION — keep physical continuity with them; do not reset, undo, or re-describe them as new): ${scene.sceneFacts.join("；")}`
      );
    }
    // Where every character stands. Characters elsewhere are NOT in this scene.
    lines.push(
      `PARTY WHEREABOUTS: ${scene.whereabouts.map((w) => `${w.name} @ ${nodeName(w.node)}`).join(" · ")}. ` +
      `Characters whose location differs from this scene's are NOT present here — do not show them acting, speaking, or perceiving in this scene, and do not tell ${scene.actorName} what happened in scenes they did not witness (players can read everything; the CHARACTERS cannot).`
    );
  }

  // NPC presence — server-computed, GM must not add or remove NPCs from the scene.
  const allNpcsHere = npcsPresentAt(graph, state, currentRound, objectiveProgress, sceneNode, npcRoster, npcStates);
  const npcsHere = allNpcsHere.filter((key) => !isNpcDead(key, npcRoster, npcStates));
  const placedKeys = new Set(graph.npc_placements.map((p) => npcStateKey(p.npc, npcRoster)));
  const anchoredElsewhere = Array.from(new Set(Object.keys(npcStates).map((r) => npcStateKey(r, npcRoster))))
    .filter((key) => !placedKeys.has(key) && !isNpcDead(key, npcRoster, npcStates))
    .flatMap((key) => {
      const p = resolveNpcPresence(graph, state, currentRound, objectiveProgress, key, npcRoster, npcStates);
      return p.kind === "at" && p.node !== sceneNode
        ? [`${npcDisplayName(key, npcRoster)} @ ${nodeName(p.node)}`]
        : [];
    });
  if (npcsHere.length > 0) {
    lines.push(`NPCS PRESENT HERE: ${npcsHere.map((ref) => npcDisplayName(ref, npcRoster)).join("、")}`);
  }
  if (anchoredElsewhere.length > 0) {
    lines.push(
      `NPCS AT OTHER LOCATIONS (NOT in this scene — do NOT describe them appearing, speaking, or attacking here): ${anchoredElsewhere.join("、")}`
    );
  }
  if (graph.npc_placements.length > 0) {
    lines.push("NPCs not listed above are NOT at this location — do not introduce them into the current scene unless an encounter fires.");
  }

  const found = graph.nodes.flatMap((n) => n.evidence).filter((e) => state.evidence_found.includes(e.id));
  if (found.length) lines.push(`EVIDENCE THE PARTY HOLDS: ${found.map((e) => e.name).join("、")}`);

  // Server-computed exits: in edges mode 可前往 = reachable via open paths from
  // the scene's node (not every unlocked node); free mode = v1 lists unchanged.
  const exits = computeExits(graph, state, sceneNode);
  const unlockedOthers = exits.open;
  const discoveredLocked = exits.locked;
  const exitsParts: string[] = [];
  // Split 可前往 by novelty so the GM can see, without inferring it from the
  // history, which way is actually new — and prefer that when suggesting moves.
  const { fresh: freshExits, seen: seenExits } = partitionExitsByNovelty(unlockedOthers, state);
  if (freshExits.length) exitsParts.push(`可前往（未探索）：${freshExits.map((n) => nodeName(n.id)).join("、")}`);
  if (seenExits.length) exitsParts.push(`可前往（已去過）：${seenExits.map((n) => nodeName(n.id)).join("、")}`);
  if (discoveredLocked.length) exitsParts.push(`已知但尚未能進入：${discoveredLocked.map((n) => nodeName(n.id)).join("、")}`);
  if (exitsParts.length) lines.push(`KNOWN LOCATIONS — ${exitsParts.join(" | ")}`);
  if (freshExits.length) {
    lines.push(
      `EXPLORATION BIAS: when one of your 2 choices is a move, prefer a 未探索 exit (${freshExits
        .map((n) => nodeName(n.id))
        .join("、")}) over a 已去過 one — new ground advances the story, backtracking does not. ` +
        `Write it as 「前往<地點全名>」 with NO skill tag: walking to a known open exit is not a skill check.`
    );
  }
  lines.push("Locations not listed above are UNKNOWN to the players — never name, confirm, or hint at their existence until the system announces them.");
  const mover = scene ? scene.actorName : "the party";
  lines.push("Positions are server-decided; narrate only the server-confirmed position and travel outcome below.");

  if (travel) {
    if (travel.kind === "arrived") {
      lines.push(
        `TRAVEL THIS TURN: ${mover} has MOVED to ${travel.node.name}. Narrate the transition and the new scene.${
          travel.firstVisit && travel.node.on_enter ? ` FIRST-VISIT BEAT: ${travel.node.on_enter}` : ""
        }`
      );
    } else if (travel.kind === "soft_wall") {
      lines.push(
        `TRAVEL BLOCKED: ${mover} tried to go to ${travel.node.name}, which is NOT yet accessible. Narrate an in-world reason entry fails${
          travel.node.locked_narration ? `（建議：${travel.node.locked_narration}）` : ""
        }. You may hint at what might open the way, but do NOT let them in. ${mover} stays where they are.`
      );
    } else if (travel.kind === "blocked_path") {
      lines.push(`TRAVEL BLOCKED: no direct route to ${travel.node.name} from here. Keep ${mover} here. Do not name an intermediate stop.`);
    } else if (travel.kind === "refused") {
      lines.push(
        `The destination is unclear or unavailable. Stay here. Do not confirm any unseen location or award any item.`
      );
    } else if (travel.kind === "off_graph") {
      lines.push(
        [
          `OFF-GRAPH MOVEMENT (STRICT — this scenario's map is FIXED to the KNOWN LOCATIONS listed above; there is nothing beyond it):`,
          `the actor tried to leave to a place that is NOT on the map (e.g. "go outside", "leave this room", a street, a shop, "anywhere else"). Do NOT invent a new area, side-scene, exterior, or destination, and do NOT let anyone leave the map. Keep ${mover} at this scene's location.`,
          `Narrate briefly and in-world why they can't simply wander off that way (the exit is blocked/leads nowhere useful/there is no reason to leave), then point them at the real routes: name the 可前往 locations as the only ways onward.${discoveredLocked.length ? " Locked-but-known places exist too, but stay closed until their conditions are met." : ""}`,
          `Award no evidence, confirm no hidden place, advance no unlock condition.`,
        ].join(" ")
      );
    }
  }

  // Split-party: the 3 suggested choices are for the NEXT character. When they
  // stand in the SAME scene just narrated, the GM writes them (it knows the
  // scene intimately). When they stand ELSEWHERE, the GM never saw that scene —
  // the SERVER composes their choices from that node's own data
  // (composeSceneChoices) and the GM's are discarded, so tell it not to try.
  if (scene && scene.nextNode) {
    if (scene.nextNode === scene.actorNode) {
      lines.push(
        `NEXT TURN'S SCENE (for the 2 suggested choices ONLY): ${scene.nextName} acts next, HERE at this same location. ` +
        `The choices MUST be actions ${scene.nextName} can take at this location or moving to one of its 可前往 exits. ` +
        `Do NOT reference other characters, their discoveries, or what is happening in their scenes — ${scene.nextName} may not even know about those.`
      );
    } else {
      // The next actor is somewhere else. Their 3 choices are produced by a
      // SEPARATE scene-locked call (lib/ai/scene-choices.ts) whose only context
      // is THEIR location — this GM must not attempt them. Every prompt-level
      // attempt leaked the narrated scene into the other player's buttons,
      // because the GM names objects from its own narration (香爐, a crack in
      // the wall) that exist in no structured data, so no filter could catch
      // them. Isolation is the guarantee; this stub also saves tokens.
      lines.push(
        `NEXT TURN: ${scene.nextName} acts next from a DIFFERENT location (${nodeName(scene.nextNode)}). ` +
        `Their suggested choices are handled by the system — output "choices": [] and write none yourself.`
      );
    }
  }

  const deadBeatDirective = (name: string, beat: string) =>
    `AUTHORED EVENT TRIGGERED (DEAD NPC CONSTRAINT — ${name} IS DEAD ☠, see NPC STATUS): Consistent with "a dead NPC cannot act", ${name} CANNOT appear alive, arrive, knock, speak, or act in person. If the beat below only depicts ${name} acting as a living person, omit it completely; otherwise narrate ONLY the parts that do not require ${name} to be alive (such as other characters, a public or off-screen event, or an explicitly ghostly/posthumous phenomenon established by the scenario). Beat: ${beat}`;
  for (const pending of state.pending_beats ?? []) {
    if (pending.node !== sceneNode) continue;
    if (pending.beat === "entry") {
      if (current?.on_enter) lines.push(`PREVIOUS ARRIVAL HERE — narrate this outstanding beat once: ${current.on_enter}`);
      continue;
    }
    const enc = graph.npc_encounters[pending.beat];
    if (!enc?.beat) continue;
    const dead = isNpcDead(enc.npc, npcRoster, npcStates);
    if (dead && !enc.beat.trim()) continue;
    lines.push(
      dead
        ? deadBeatDirective(npcDisplayName(enc.npc, npcRoster), enc.beat.trim())
        : `PREVIOUS ARRIVAL HERE — narrate this outstanding beat once: ${enc.beat}`,
    );
  }
  // Triggered NPC encounters this turn.
  for (const enc of firedEncounters) {
    const name = npcDisplayName(enc.npc, npcRoster);
    if (isNpcDead(enc.npc, npcRoster, npcStates)) {
      const beat = enc.beat.trim();
      if (beat) lines.push(deadBeatDirective(name, beat));
      continue;
    }
    lines.push(
      enc.at
        ? `NPC ENCOUNTER THIS TURN — ${name} is here at ${scene ? `${scene.actorName}'s` : "the party's"} current location and makes contact now. Weave this into the scene immediately. Beat: ${enc.beat}`
        : `NPC ENCOUNTER THIS TURN — ${name} arrives / makes contact with the party regardless of location. Weave this into the scene immediately. Beat: ${enc.beat}`
    );
  }

  if (stuckHint) {
    lines.push(`PACING NUDGE (party has stalled — weave this hint into the scene naturally, never as a system message): ${stuckHint}`);
  }

  return lines.join("\n");
}

/** Short display name helper for UI / logs. */
export function locationShortName(name: string): string {
  return shortName(name);
}

// ── Legacy location migration ──────────────────────────────────────────────────

/** Minimal shape of a legacy free-text location entry. */
export interface LegacyLocationEntry {
  name: string;
  clues?: string;
  items?: string;
  reveal_image?: string;
  reveal_text?: string;
}

/**
 * Convert the old free-text `locations` array into LocationGraph nodes so the
 * legacy system can be retired without losing data or the player-facing
 * search-reveal feature.
 *
 * Each entry becomes an ALWAYS-UNLOCKED node (legacy locations had no gating, so
 * the party can reach them all freely). Clues/items fold into the GM-facing
 * `desc`; any reveal image/text becomes a searchable evidence piece carrying the
 * same media, so a successful search still surfaces it to players exactly as
 * before.
 */
export function nodesFromLegacyLocations(locs: LegacyLocationEntry[]): LocationNode[] {
  return locs
    .filter((l) => l && typeof l.name === "string" && l.name.trim())
    .slice(0, 40)
    .map((l, i): LocationNode => {
      const descParts: string[] = [];
      if (l.clues?.trim()) descParts.push(`線索：${l.clues.trim()}`);
      if (l.items?.trim()) descParts.push(`物品：${l.items.trim()}`);
      const reveal = (l.reveal_image?.trim() || l.reveal_text?.trim()) ? {
        id: `loc${i + 1}_find`,
        name: "搜索發現",
        tags: [],
        how: "搜索此地點",
        reveal_image: l.reveal_image?.trim() || undefined,
        reveal_text: l.reveal_text?.trim() || undefined,
      } as EvidenceDef : null;
      return {
        id: `loc${i + 1}`,
        name: l.name.trim(),
        desc: descParts.join("\n"),
        initial: "unlocked",
        unlock: [],
        evidence: reveal ? [reveal] : [],
        on_enter: "",
        locked_narration: "",
        stuck_hint: "",
        discovers: [],
      };
    });
}
