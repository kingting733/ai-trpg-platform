// Automatic walk-through: can this scenario actually be FINISHED?
//
// The other checks ask whether ids exist and fields survive the import. None of
// them notices a key locked inside the room it opens, a win that needs round 7
// when the story ends in round 6, or a monster in a start room with no door.
// This one plays: pure code, the engine's OWN functions (evaluateUnlocks,
// computeExits, evaluateEndings …), one investigator, every dice roll passed and
// every objective judged kindly. So whatever fails here fails for everybody.
//
// Two passes per ending:
//   1. earliest()  — an optimistic lower bound on when each fact can become
//      true. Infinite = impossible, and explain() can say why.
//   2. play()      — actually walks it. Catches what the bound cannot: dead
//      ends, contradictions, and another ending firing first.

import {
  applyActorMove, applyDiscovers, clueAvailable, computeExits, entryNodeOf, evaluateEncounters,
  evaluateNpcPlacements, evaluateUnlocks, initLocationState, locationShortName,
  type LocationGraph, type LocationNode, type UnlockTerm,
} from "@/lib/game/locations";
import { evaluateEndings, type ScenarioEnding } from "@/lib/game/endings";
import { defaultVictoryIds, endingProgress, goalJudge, goalReady, settleGoals, type GoalContext } from "@/lib/game/objective-rules";
import type { ScenarioObjective } from "@/lib/game/objectives-def";
import { coerceDisposition } from "@/lib/game/npc-combat";
import { npcStateKey, type NpcRef } from "@/lib/game/npc";

export interface WalkInput {
  graph: LocationGraph;
  endings: ScenarioEnding[];
  objectives: ScenarioObjective[];
  npcs: { id?: string; name: string; disposition?: unknown }[];
  /** The story is lost once this round finishes. */
  turnLimit: number | null;
}

export interface WalkReport { blocking: string[]; warnings: string[]; info: string[] }

const PLAYER = "walker";
/** Rounds to try when the scenario sets no deadline of its own. */
const OPEN_ENDED_ROUNDS = 60;
/** Orders to try before calling an ending unplayable. */
const ATTEMPTS = 150;

type Need =
  | { kind: "visit"; id: string }
  | { kind: "item"; id: string }
  | { kind: "objective"; id: string }
  | { kind: "kill"; id: string };

export function walkScenario(input: WalkInput): WalkReport {
  const { graph, objectives, npcs, turnLimit } = input;
  const blocking: string[] = [];
  const warnings: string[] = [];
  const info: string[] = [];

  const roster: NpcRef[] = npcs.map((n) => ({ id: n.id, name: n.name }));
  const node = new Map(graph.nodes.map((n) => [n.id, n]));
  const placeName = (id: string) => locationShortName(node.get(id)?.name ?? id);
  const itemHome = new Map<string, LocationNode>();
  for (const n of graph.nodes) for (const e of n.evidence) {
    const first = itemHome.get(e.id);
    if (first) blocking.push(`證物 id「${e.id}」重複使用（${locationShortName(first.name)}、${locationShortName(n.name)}）——系統只認 id，拿到一件，另一件就永遠拿不到。每件證物要有自己的 id。`);
    else itemHome.set(e.id, n);
  }
  const itemName = (id: string) => itemHome.get(id)?.evidence.find((e) => e.id === id)?.name ?? id;

  // The engine adds this one itself when the creator wrote no victory.
  const required = defaultVictoryIds(objectives).map((id) => `objective:${id}`);
  const endings: ScenarioEnding[] = [...input.endings];
  if (!endings.some((e) => e.type === "victory" && e.condition.length) && required.length) {
    endings.push({ id: "_default_victory", name: "任務完成（系統預設）", type: "victory", condition: [required], description: "", priority: -100 });
  }
  endings.sort((a, b) => b.priority - a.priority);

  const start = initLocationState(graph).current;
  if (!start) return { blocking, warnings, info };

  const goal = new Map(objectives.map((o) => [o.id, o]));
  // An objective happens where its `at` says; without one, at the only place
  // its text names.
  const objectivePlace = new Map<string, string>();
  for (const o of objectives) {
    if (goalJudge(o) === "keep") continue; // never "done" anywhere, only still true at the end
    if (o.at && goalJudge(o) !== "ai") {
      const spot = node.has(o.at) ? o.at : (entryNodeOf(graph, o.at) ?? graph.nodes.find((n) => n.container === o.at))?.id;
      if (spot) { objectivePlace.set(o.id, spot); continue; }
    }
    const text = o.text.replace(/[（(][^（）()]*[）)]/g, "");
    const named = graph.nodes.filter((n) => text.includes(locationShortName(n.name)));
    // 「北極館」 inside 「北極館下層隧道」 is one place, not two.
    const distinct = named.filter((n) => !named.some((m) => m !== n && locationShortName(m.name).includes(locationShortName(n.name))));
    if (distinct.length === 1) objectivePlace.set(o.id, distinct[0].id);
  }

  // ── 1. earliest round for every fact ──────────────────────────────────────
  const links = new Map<string, string[]>(); // to → from[]
  if (graph.travel_mode === "edges") {
    const at = (id: string) => (node.has(id) ? id : entryNodeOf(graph, id)?.id ?? null);
    const link = (a: string, b: string) => links.set(b, [...(links.get(b) ?? []), a]);
    for (const e of graph.edges) {
      const a = at(e.from), b = at(e.to);
      if (!a || !b) continue;
      link(a, b);
      if (e.two_way) link(b, a);
    }
    for (const c of graph.containers) {
      if (!c.all_children_connected) continue;
      const kids = graph.nodes.filter((n) => n.container === c.id);
      for (const a of kids) for (const b of kids) if (a.id !== b.id) link(a.id, b.id);
    }
  }

  const reach = new Map<string, number>(graph.nodes.map((n) => [n.id, Infinity]));
  const got = new Map<string, number>(Array.from(itemHome.keys()).map((id) => [id, Infinity]));
  const done = new Map<string, number>(objectives.map((o) => [o.id, Infinity]));
  reach.set(start, 1);
  const placed = (name: string) => {
    const key = npcStateKey(name, roster);
    return graph.npc_placements.filter((p) => npcStateKey(p.npc, roster) === key);
  };

  const termAt = (term: UnlockTerm): number => {
    const [kind, a = "", b = ""] = term.split(":");
    switch (kind) {
      case "visit": return reach.get(a) ?? Infinity;
      case "item": return got.get(a) ?? Infinity;
      case "objective": return done.get(a) ?? Infinity;
      case "round": return a.trim() && Number.isFinite(Number(a)) ? Math.max(1, Number(a)) : Infinity;
      case "after": return b.trim() && Number.isFinite(Number(b)) ? (reach.get(a) ?? Infinity) + Math.max(0, Number(b)) : Infinity;
      case "count": {
        const need = Number(b);
        if (!b.trim() || !Number.isFinite(need)) return Infinity;
        if (need <= 0) return 1;
        const times = Array.from(itemHome.entries())
          .filter(([id, n]) => n.evidence.some((e) => e.id === id && e.tags.includes(a)))
          .map(([id]) => got.get(id)!).sort((x, y) => x - y);
        return times[need - 1] ?? Infinity;
      }
      case "npc_alive": return 1;
      case "npc_dead": {
        const rows = placed(term.slice(9));
        if (!rows.length) return 1; // unplaced NPCs are wherever the player is
        return Math.min(...rows.map((p) => Math.max(reach.get(p.at) ?? Infinity, whenAt(p.when))));
      }
      default: return Infinity;
    }
  };
  const groupAt = (g: UnlockTerm[]) => Math.max(1, ...g.map(termAt));
  const whenAt = (w: UnlockTerm[][]) => (w.length ? Math.min(...w.map(groupAt)) : 1);
  const holderAt = (how: string): number => {
    const holder = roster.filter((n) => n.name && how.includes(n.name)).sort((a, b) => b.name.length - a.name.length)[0];
    return holder ? termAt(`npc_dead:${holder.name}`) : 1;
  };

  for (let changed = true; changed;) {
    changed = false;
    const lower = (m: Map<string, number>, id: string, v: number) => {
      if (v < (m.get(id) ?? Infinity)) { m.set(id, v); changed = true; }
    };
    for (const n of graph.nodes) {
      const open = n.initial === "unlocked" ? 1 : n.unlock.length ? whenAt(n.unlock) : Infinity;
      const way = graph.travel_mode === "edges" ? Math.min(Infinity, ...(links.get(n.id) ?? []).map((p) => reach.get(p)! + (p === start ? 0 : 1))) : 1; // one road per turn
      if (n.id !== start) lower(reach, n.id, Math.max(open, way));
      const here = reach.get(n.id)! + (n.id === start ? 0 : 1);
      for (const e of n.evidence) lower(got, e.id, Math.max(here, whenAt(e.when ?? [])));
    }
    for (const o of objectives) {
      const at = objectivePlace.get(o.id);
      const rule = goalJudge(o) === "ai" ? 1 : whenAt(o.when ?? []);
      lower(done, o.id, Math.max(at ? reach.get(at)! : 1, rule));
    }
  }

  // ── why something is impossible ───────────────────────────────────────────
  const explain = (term: UnlockTerm, trail: string[] = []): string => {
    const [kind, a = "", b = ""] = term.split(":");
    if (trail.includes(term)) return "繞了一圈回到自己，誰都沒辦法先成立";
    const next = [...trail, term];
    const blame = (w: UnlockTerm[][]): string => {
      const g = w[0]?.find((t) => termAt(t) === Infinity);
      return g ? `，而它需要 ${g}：${explain(g, next)}` : "";
    };
    switch (kind) {
      case "visit": case "after": {
        const n = node.get(a);
        if (!n) return `沒有 ${a} 這個地點`;
        if (kind === "after" && !(b.trim() && Number.isFinite(Number(b)))) return "沒有寫要等幾回合";
        if (n.initial !== "unlocked" && !n.unlock.length) return `「${placeName(a)}」沒有 unlock 條件，玩家永遠進不去（discovers 只會讓它顯示在地圖上，不會開門）`;
        if (n.initial !== "unlocked" && whenAt(n.unlock) === Infinity) return `「${placeName(a)}」打不開${blame(n.unlock)}`;
        return `沒有路能走到「${placeName(a)}」`;
      }
      case "item": {
        const home = itemHome.get(a);
        if (!home) return `沒有 ${a} 這件證物`;
        if (reach.get(home.id) === Infinity) return `「${itemName(a)}」放在「${placeName(home.id)}」${trail.includes(`visit:${home.id}`) ? "裡面，要先進去才拿得到，但進去又要先有它" : `，${explain(`visit:${home.id}`, next)}`}`;
        return `「${itemName(a)}」的取得條件不會成立${blame(home.evidence.find((e) => e.id === a)?.when ?? [])}`;
      }
      case "count": {
        const all = Array.from(itemHome.values()).flatMap((n) => n.evidence).filter((e) => e.tags.includes(a)).length;
        return `需要 ${b} 件帶「${a}」標籤的證物，但全劇本只有 ${all} 件${all >= Number(b) ? "，其中有些拿不到" : ""}`;
      }
      case "objective": {
        const at = objectivePlace.get(a);
        const o = goal.get(a);
        if (o && goalJudge(o) !== "ai" && whenAt(o.when ?? []) === Infinity) return `目標「${o.text.slice(0, 24)}」的判定條件不會成立${blame(o.when ?? [])}`;
        return at ? `這個目標要在「${placeName(at)}」做，${explain(`visit:${at}`, next)}` : "目標不存在";
      }
      case "npc_dead": return "玩家碰不到這個 NPC";
      default: return "條件寫法不正確";
    }
  };

  // ── 2. play one ending through ────────────────────────────────────────────
  const lastRound = turnLimit ?? OPEN_ENDED_ROUNDS;
  // Small deterministic generator: the same scenario always gets the same verdict.
  const shuffled = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  /** Everything that has to happen before these terms can hold. */
  const needsOf = (group: UnlockTerm[], pick: (w: UnlockTerm[][]) => UnlockTerm[], rnd: (() => number) | null): Need[] => {
    const out = new Map<string, Need>();
    const opened = new Set<string>();
    const add = (n: Need): boolean => {
      const key = `${n.kind}:${n.id}`;
      if (out.has(key)) return false;
      out.set(key, n);
      return true;
    };
    const openPlace = (id: string): void => {
      if (opened.has(id)) return;
      opened.add(id);
      const n = node.get(id);
      if (!n) return;
      if (n.initial !== "unlocked" && n.unlock.length) pick(n.unlock).forEach(term);
      if (graph.travel_mode === "edges" && id !== start) {
        // Which road in matters: the front gate may also be what triggers a
        // different ending. The first attempt takes the quickest.
        const ways = (links.get(id) ?? []).filter((a) => reach.get(a)! < Infinity).sort((a, b) => reach.get(a)! - reach.get(b)!);
        const from = rnd ? ways[Math.floor(rnd() * ways.length)] : ways[0];
        if (from) openPlace(from);
      }
    };
    const term = (t: UnlockTerm): void => {
      const [kind, a = "", b = ""] = t.split(":");
      if (kind === "visit" || kind === "after") { if (add({ kind: "visit", id: a })) openPlace(a); }
      else if (kind === "item") {
        const home = itemHome.get(a);
        if (!home || !add({ kind: "item", id: a })) return;
        openPlace(home.id);
        const when = home.evidence.find((e) => e.id === a)?.when;
        if (when?.length) pick(when).forEach(term);
      } else if (kind === "count") {
        Array.from(itemHome.entries())
          .filter(([id, n]) => n.evidence.some((e) => e.id === id && e.tags.includes(a)))
          .sort(([x], [y]) => got.get(x)! - got.get(y)!).slice(0, Number(b) || 0)
          .forEach(([id]) => term(`item:${id}`));
      } else if (kind === "objective") {
        const o = goal.get(a);
        if (!o || opened.has(`objective:${a}`)) return;
        opened.add(`objective:${a}`);
        if (goalJudge(o) !== "ai" && o.when?.length) pick(o.when).forEach(term);
        if (goalJudge(o) === "keep") return;
        add({ kind: "objective", id: a });
        const at = objectivePlace.get(a);
        if (at) openPlace(at);
      } else if (kind === "npc_dead") {
        const who = t.slice(9);
        if (!add({ kind: "kill", id: who })) return;
        const rows = placed(who).filter((p) => reach.get(p.at)! < Infinity).sort((x, y) => whenAt(x.when) - whenAt(y.when));
        if (rows[0]) { openPlace(rows[0].at); if (rows[0].when.length) pick(rows[0].when).forEach(term); }
      }
    };
    group.forEach(term);
    return Array.from(out.values());
  };

  interface Outcome { fired: ScenarioEnding | null; round: number; left: string[] }
  const play = (group: UnlockTerm[] | null, rnd: (() => number) | null, onTurn?: (round: number, exits: number, hostile: string | null) => void): Outcome => {
    const state = initLocationState(graph);
    const progress: Record<string, { done?: boolean }> = {};
    const npcStates: Record<string, { alive: boolean }> = {};
    let pos = start;
    state.positions[PLAYER] = pos;
    applyDiscovers(graph, state, pos);
    const best = (w: UnlockTerm[][]) => {
      const possible = w.filter((g) => groupAt(g) < Infinity);
      const sorted = possible.sort((a, b) => groupAt(a) - groupAt(b));
      return (rnd ? sorted[Math.floor(rnd() * sorted.length)] : sorted[0]) ?? w[0];
    };
    let left: string[] = [];
    const needs = group ? needsOf(group, best, rnd) : [];
    const last = new Set((group ?? []).filter((t) => t.startsWith("visit:")).map((t) => t.slice(6)));

    for (let round = 1; round <= lastRound; round++) {
      evaluateUnlocks(graph, state, round, progress);
      const here = () => evaluateNpcPlacements(graph, state, round, progress, pos, roster)
        .filter((ref) => npcStates[npcStateKey(ref, roster)]?.alive !== false);
      const open = computeExits(graph, state, pos).open.map((n) => n.id);
      const rules = (at: string): GoalContext => ({ state, graph, npcStates, round, roster, node: at });
      /** First step of the way to a place through open doors; null = no way yet.
       *  Never through the ending's own destination by accident. */
      const step = (to: string): string | null => {
        const first = new Map<string, string>();
        const queue: string[] = [];
        const look = (from: string, via: string | null) => {
          for (const n of computeExits(graph, state, from).open) {
            if (n.id === pos || first.has(n.id) || (last.has(n.id) && n.id !== to)) continue;
            first.set(n.id, via ?? n.id);
            queue.push(n.id);
          }
        };
        look(pos, null);
        while (queue.length && !first.has(to)) { const at = queue.shift()!; look(at, first.get(at)!); }
        return first.get(to) ?? null;
      };
      if (onTurn) {
        const enemy = here().find((ref) => coerceDisposition(npcs.find((n) => npcStateKey(n.name, roster) === npcStateKey(ref, roster))?.disposition) === "hostile");
        onTurn(round, open.length, enemy ? npcs.find((n) => npcStateKey(n.name, roster) === npcStateKey(enemy, roster))!.name : null);
      }

      const pending = needs.filter((n) =>
        n.kind === "visit" ? !state.visited.includes(n.id)
        : n.kind === "item" ? !state.evidence_found.includes(n.id)
        : n.kind === "objective" ? !progress[n.id]?.done
        : npcStates[npcStateKey(n.id, roster)]?.alive !== false);
      /** Where it can be done this round; null = not yet. */
      const spot = (n: Need): string | null => {
        if (n.kind === "visit") return n.id;
        if (n.kind === "item") {
          const home = itemHome.get(n.id)!;
          const e = home.evidence.find((x) => x.id === n.id)!;
          const npcsHere = evaluateNpcPlacements(graph, state, round, progress, home.id, roster);
          return clueAvailable(e, graph, state, { round, progress, roster, npcsHere }) ? home.id : null;
        }
        if (n.kind === "objective") {
          const at = objectivePlace.get(n.id) ?? pos;
          return goalJudge(goal.get(n.id)!) === "ai" || goalReady(goal.get(n.id)!, progress, rules(at)) ? at : null;
        }
        if (!placed(n.id).length) return pos;
        return graph.nodes.find((x) => evaluateNpcPlacements(graph, state, round, progress, x.id, roster)
          .some((ref) => npcStateKey(ref, roster) === npcStateKey(n.id, roster)))?.id ?? null;
      };
      const can = pending
        .map((n) => ({ n, at: spot(n) }))
        .filter((x): x is { n: Need; at: string } => !!x.at && (x.at === pos ? x.n.kind !== "visit" : step(x.at) !== null));
      // Hold back what would end the story: the ending's own destination, then
      // objectives with no place of their own.
      const rank = (x: { n: Need; at: string }) =>
        (last.has(x.at) && x.at !== pos ? 4 : 0) + (x.n.kind === "objective" && !objectivePlace.has(x.n.id) ? 2 : 0) + (x.at === pos ? 0 : 1);
      if (rnd) for (let i = can.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [can[i], can[j]] = [can[j], can[i]]; }
      can.sort((x, y) => rank(x) - rank(y));
      let act = can[0];
      // Nothing left but the destination, while something is still on a timer: wait.
      if (act && last.has(act.at) && act.at !== pos && pending.some((n) => n !== act.n && !(n.kind === "visit" && last.has(n.id)) && spot(n) !== act.at)) {
        if (!rnd || rnd() < 0.7) act = undefined as any;
      }
      if (act) {
        if (act.at !== pos) { const to = step(act.at)!; applyActorMove(graph, state, PLAYER, to, round); pos = to; }
        else if (act.n.kind === "item") state.evidence_found.push(act.n.id);
        else if (act.n.kind === "objective") progress[act.n.id] = { done: true };
        else if (act.n.kind === "kill") npcStates[npcStateKey(act.n.id, roster)] = { alive: false };
      }
      evaluateUnlocks(graph, state, round, progress);
      evaluateEncounters(graph, state, round, progress, pos, roster);
      for (const id of settleGoals(objectives, progress, rules(pos))) progress[id] = { done: true };
      evaluateUnlocks(graph, state, round, progress);
      const fired = evaluateEndings(endings, state, graph, npcStates, endingProgress(objectives, progress, rules(pos)), round, roster, [PLAYER]);
      left = needs.filter((n) =>
        n.kind === "visit" ? !state.visited.includes(n.id)
        : n.kind === "item" ? !state.evidence_found.includes(n.id)
        : n.kind === "objective" ? !progress[n.id]?.done
        : npcStates[npcStateKey(n.id, roster)]?.alive !== false)
        .map((n) => n.kind === "visit" ? `走到「${placeName(n.id)}」`
          : n.kind === "item" ? `拿到「${itemName(n.id)}」`
          : n.kind === "objective" ? `完成目標「${objectives.find((o) => o.id === n.id)?.text.slice(0, 24) ?? n.id}」`
          : `打倒「${n.id}」`);
      if (fired) return { fired, round, left };
    }
    return { fired: null, round: lastRound, left };
  };

  // ── verdicts ──────────────────────────────────────────────────────────────
  // Doing nothing at all: must not win, must not end at once, must not be a
  // beating with no way out.
  let trapped: { round: number; name: string } | null = null;
  const idle = play(null, null, (round, exits, hostile) => {
    if (!trapped && hostile && exits === 0) trapped = { round, name: hostile };
  });
  if (trapped) {
    const t = trapped as { round: number; name: string };
    blocking.push(`第 ${t.round} 回合，敵人「${t.name}」就在起點「${placeName(start)}」，但那時沒有任何地方可以去——玩家只能站著挨打。讓至少一個出口在他出現之前打開，或讓他晚一點出現。`);
  }
  if (idle.fired && idle.round === 1) {
    blocking.push(`結局「${idle.fired.name}」在第 1 回合、玩家還沒做任何事就會觸發——條件太容易成立（起點一開始就算「去過」）。`);
  } else if (idle.fired?.type === "victory") {
    blocking.push(`玩家什麼都不做，第 ${idle.round} 回合也會觸發勝利結局「${idle.fired.name}」。`);
  }

  const isClock = (e: ScenarioEnding) => e.condition.some((g) => g.length > 0 && g.every((t) => t.startsWith("round:")));
  const deadline = idle.fired && idle.fired.type !== "victory" ? idle.round : turnLimit;
  let quickest: number | null = null;

  for (const ending of endings) {
    if (!ending.condition.length) {
      warnings.push(`結局「${ending.name}」沒有任何條件——它永遠不會觸發。`);
      continue;
    }
    const possible = ending.condition.filter((g) => groupAt(g) < Infinity);
    if (!possible.length) {
      const stuck = ending.condition[0].find((t) => termAt(t) === Infinity)!;
      blocking.push(`試走：結局「${ending.name}」走不到。條件 ${stuck}：${explain(stuck)}。`);
      continue;
    }
    if (possible.length < ending.condition.length) {
      const dead = ending.condition.find((g) => groupAt(g) === Infinity)!;
      const stuck = dead.find((t) => termAt(t) === Infinity)!;
      warnings.push(`試走：結局「${ending.name}」其中一組條件（${dead.join(" + ")}）不可能成立——${stuck}：${explain(stuck)}。`);
    }
    if (isClock(ending) && idle.fired === ending) continue; // seen firing on its own

    let win: number | null = null;
    const instead = new Map<ScenarioEnding, number>();
    let left: string[] | null = null; // the attempt that got closest
    for (const group of possible.sort((a, b) => groupAt(a) - groupAt(b))) {
      for (let i = 0; i < ATTEMPTS; i++) {
        const r = play(group, i === 0 ? null : shuffled(i * 7919));
        if (r.fired === ending) { win = win === null ? r.round : Math.min(win, r.round); if (i > 8) break; }
        else {
          if (r.fired) instead.set(r.fired, (instead.get(r.fired) ?? 0) + 1);
          if (!left || r.left.length < left.length) left = r.left;
        }
        if (win !== null && i >= 8) break;
      }
    }
    if (win === null) {
      const other = Array.from(instead.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
      const short = (left ?? []).slice(0, 3).join("、");
      const line = `試走：結局「${ending.name}」走不到——${
        short && (!other || isClock(other))
          ? `試過各種順序，${other ? `到「${other.name}」觸發時` : "到最後"}還是沒辦法${short}。可能是期限太早、走進去就出不來，或要找的人不在那裡。`
          : other && !isClock(other)
          ? `照著它的條件走，會先觸發「${other.name}」（${other.id}）。檢查 priority，以及兩個結局的條件是否互相蓋住。`
          : `該做的都做得到，條件卻不會同時成立（互相矛盾，或要等的時間比期限還晚）。`
      }`;
      (ending.type === "victory" ? blocking : warnings).push(line);
      continue;
    }
    info.push(`試走：結局「${ending.name}」走得到，最快第 ${win} 回合。`);
    if (ending.type === "victory") quickest = quickest === null ? win : Math.min(quickest, win);
  }

  if (quickest !== null && deadline !== null && quickest > deadline * 0.75) {
    warnings.push(`試走：每次擲骰都成功、一步不浪費，最快也要第 ${quickest} 回合才能贏，而期限是第 ${deadline} 回合——實際玩幾乎來不及。放寬期限，或縮短必經的步驟。`);
  }
  const clock = endings.find((e) => e.type === "failure" && isClock(e));
  const late = clock && endings.find((e) => e.type === "victory" && e.priority < clock.priority);
  if (clock && late) {
    warnings.push(`期限結局「${clock.name}」的 priority 比勝利結局「${late.name}」高——玩家在最後一回合達成勝利，仍然會判輸。把期限結局的 priority 調到最低。`);
  }
  for (const n of graph.nodes) {
    if (n.id !== start && reach.get(n.id)! < Infinity && graph.travel_mode === "edges") {
      const all = { ...initLocationState(graph), status: Object.fromEntries(graph.nodes.map((x) => [x.id, "unlocked" as const])) };
      if (!computeExits(graph, all, n.id).open.length && !endings.some((e) => e.condition.flat().includes(`visit:${n.id}`))) {
        warnings.push(`「${placeName(n.id)}」進得去、出不來（沒有任何往外的路），也沒有結局在那裡發生——玩家會被困住。`);
      }
    }
  }
  return { blocking, warnings, info };
}
