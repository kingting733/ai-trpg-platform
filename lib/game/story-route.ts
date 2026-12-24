import type { Entity, StoryIndex, Term } from "./story-relations";
import { act, checkRule, DEFAULT_VICTORY, effectiveEndings, liveEndings, startRun, whereIs, type Action, type Reader, type Turn, type World } from "./story-run";

// Finds one way to reach an ending. Every step goes through act(), so a route
// that is returned has already been judged by the live game's own rules.
// Finding none proves nothing: the search is a heuristic with a budget.

export type Route = { actions: Action[]; turns: Turn[]; places: string[]; rounds: number; goals: number; solo: boolean };
export type EndingPlan = { id: string; name: string; owner?: Entity; rule?: Entity["rules"][number]; route?: Route; why?: string };
type Step = { world: World; turns: Turn[]; places: string[]; actions: Action[]; spent: boolean; goals: number };
type Mode = { solo: boolean; shy: boolean };

const BUDGET = 1500;
const LONGEST_WAIT = 60;

export function planEndings(index: StoryIndex, problems: { target: Entity; text: string }[]): EndingPlan[] {
  if (!index.graph) return [];
  const owners = new Map(liveEndings(index).map(e => [e.ending.id, e.owner]));
  return effectiveEndings(index).map(ending => {
    const owner = owners.get(ending.id);
    const rule: Entity["rules"][number] = ending.id === DEFAULT_VICTORY ? { label: "達成結局", groups: [index.goals
      .filter((g, i) => g.id && index.draft.objectives?.[i]?.required !== false && ending.condition[0].includes("objective:" + g.id))
      .map((g): Term => ({ raw: "objective:" + g.id, kind: "objective", ref: g.id, amount: 0, label: "完成", targets: [g] }))] }
      : owner?.rules[0] ?? { label: "達成結局", groups: [] };
    const base = { id: ending.id, name: ending.name, owner, rule };
    if (!rule.groups.length) return { ...base, why: "還沒設定達成條件，所以不會出現。" };
    const { route, why } = findRoute(index, ending.id, rule);
    const known = problems.find(p => p.target === owner && /無法達成/.test(p.text))?.text;
    return route ? { ...base, route } : { ...base, why: known ?? why };
  });
}

function findRoute(index: StoryIndex, goal: string, rule: Entity["rules"][number]): { route?: Route; why?: string } {
  let mode: Mode = { solo: true, shy: true };
  let left = 0;
  const early = new Map<string, string>();
  let late = false;
  const graph = index.graph!;
  const roomAt = (id: string | null) => index.playable[graph.nodes.findIndex(n => n.id === id)];
  const done = (s: Step) => s.world.ended?.id === goal;

  function take(s: Step, action: Action): Step | null {
    if (s.world.ended) return done(s) ? s : null;
    if (--left < 0) return null;
    const next = act(index, s.world, action);
    if (!next) return null;
    const { world, turn } = next;
    if (world.ended && world.ended.id !== goal) {
      if (world.ended.id) early.set(world.ended.id, world.ended.name); else late = true;
      return null;
    }
    return { world, turns: [...s.turns, turn], places: [...s.places, roomAt(world.state.current)?.name ?? ""], actions: [...s.actions, action],
      spent: action.type !== "round", goals: s.goals + Number(action.type === "goal") };
  }
  /** One player does one thing a round. */
  function step(s: Step | null, action: Action): Step | null {
    if (!s || done(s)) return s;
    const ready = mode.solo && s.spent && action.type !== "round" ? take(s, { type: "round" }) : s;
    return ready && take(ready, action);
  }
  function wait(s: Step, until: (s: Step) => boolean): Step | null {
    let now: Step | null = s;
    for (let i = 0; now && !done(now) && !until(now); i++) {
      if (i > LONGEST_WAIT) return null;
      // Places open when a round starts, but events and endings need an action.
      if (mode.solo && !now.spent) now = step(now, { type: "look" });
      now = now && !done(now) ? take(now, { type: "round" }) : now;
    }
    return now;
  }
  const cost = (s: Step) => (done(s) ? -1e9 : 0) + (mode.shy ? s.goals * 1000 : 0) + s.world.round * 10 + s.actions.length;
  function best(options: (() => Step | null)[]): Step | null {
    let top: Step | null = null;
    for (const option of options) {
      const s = option();
      if (s && (!top || cost(s) < cost(top))) top = s;
    }
    return top;
  }

  /** Meet one group of conditions. Time and goals come last, in either order, because the rest takes time anyway. */
  function meet(from: Step, terms: Term[], stack: string[], reader: Reader = "map"): Step | null {
    const rank = (t: Term) => t.targets[0]?.judge === "keep" ? 4 : t.kind === "objective" ? 2 : t.kind === "round" || t.kind === "after" ? 3 : t.kind === "npc_alive" ? 4 : 1;
    const later = terms.filter(t => rank(t) > 1).sort((a, b) => rank(a) - rank(b));
    const first = terms.filter(t => rank(t) === 1);
    const mixed = new Set(later.map(rank)).size > 1;
    // The last place may have no way back, so also try the goals before going there.
    const goals = first.length ? later.filter(t => rank(t) === 2) : [];
    const plans = orders(first).flatMap(order => [[...order, ...later], ...(mixed ? [[...order, ...[...later].reverse()]] : []),
      ...(goals.length ? [[...goals, ...order, ...later.filter(t => rank(t) !== 2)]] : [])]);
    return best(plans.map(plan => () => {
      let s: Step | null = from;
      for (const t of plan) {
        if (!s || done(s)) break;
        s = reach(s, t, stack, reader);
      }
      return s;
    }));
  }
  const holds = (s: Step, t: Term, reader: Reader) => checkRule(index, s.world, { label: "", groups: [[t]] }, reader).met;
  function reach(s: Step, t: Term, stack: string[], reader: Reader): Step | null {
    if (holds(s, t, reader)) return s;
    if (stack.includes(t.raw)) return null;
    const inner = [...stack, t.raw];
    const target = t.targets[0];
    const ok = (next: Step | null) => next && (done(next) || holds(next, t, reader)) ? next : null;
    switch (t.kind) {
      case "objective": return target ? ok(achieve(s, target, inner)) : null;
      case "round": return ok(wait(s, now => holds(now, t, reader)));
      case "visit": return target ? ok(go(s, target, inner)) : null;
      case "after": {
        const there = target && go(s, target, inner);
        return there ? ok(wait(there, now => holds(now, t, reader))) : null;
      }
      case "item": return target ? ok(fetch(s, target, inner)) : null;
      case "count": {
        let now: Step | null = s;
        for (let i = 0; now && !done(now) && !holds(now, t, reader); i++) {
          if (i >= t.targets.length) return null;
          const at: Step = now;
          now = best(t.targets.filter(e => !at.world.state.evidence_found.includes(e.id)).map(e => () => fetch(at, e, inner)));
        }
        return now;
      }
      case "npc_dead": return target ? ok(down(s, target, inner)) : null;
      default: return null;
    }
  }
  /** The AI can say yes at any time, unless the server asks for something first. */
  function achieve(s: Step, goal: Entity, stack: string[]): Step | null {
    // A kept goal needs no step of its own: meeting its conditions is enough.
    const finish = (x: Step) => goal.judge === "keep" ? x : step(x, goal.judge === "auto" ? { type: "look" } : { type: "goal", id: goal.id });
    if (!goal.judge) return finish(s);
    const { groups, place } = goal.rules[0];
    const met = (x: Step) => done(x) || !!x.world.progress[goal.id]?.done;
    return best((groups.length ? groups : [[]]).map(group => () => {
      let now = meet(s, group, stack, "goal");
      if (now && !met(now) && place) now = enter(now, place, stack);
      return now && !met(now) ? finish(now) : now;
    }));
  }
  /** Go to a room, or to any room of a region. */
  function enter(s: Step, at: Entity, stack: string[]): Step | null {
    if (at.kind !== "region") return go(s, at, stack);
    const inside = at.inside.flatMap(l => l.target?.kind === "room" ? [l.target] : []);
    if (inside.some(r => r.id === s.world.state.current)) return s;
    return best(inside.slice(0, 5).map(r => () => go(s, r, stack)));
  }
  function fetch(s: Step, item: Entity, stack: string[]) {
    const room = item.inside[0]?.target;
    return room ? step(go(s, room, stack), { type: "find", id: item.id }) : null;
  }
  function down(s: Step, npc: Entity, stack: string[]): Step | null {
    const strike = (now: Step | null): Step | null => {
      if (!now || done(now)) return now;
      const at = whereIs(index, now.world, npc);
      const room = roomAt(at.node);
      return at.anywhere ? step(now, { type: "down", npc: npc.key }) : room ? step(go(now, room, stack), { type: "down", npc: npc.key }) : null;
    };
    const now = strike(s);
    if (now) return now;
    // Not on stage yet: bring the character in by a place rule or an event.
    const entrances = [...npc.rules.filter(r => r.place).map(r => ({ rule: r, at: undefined as Entity | undefined })),
      ...index.events.filter(e => e.outgoing[0]?.target === npc).map(e => ({ rule: e.rules[0], at: e.inside[0]?.target }))];
    return best(entrances.flatMap(({ rule, at }) => rule.groups.map(group => () => {
      let ready = meet(s, group, stack);
      if (ready && at) ready = enter(ready, at, stack);
      return strike(ready && wait(ready, x => { const p = whereIs(index, x.world, npc); return p.anywhere || !!p.node; }));
    })));
  }
  function open(s: Step, room: Entity, stack: string[]): Step | null {
    const key = "open:" + room.key;
    const free = (x: Step) => x.world.state.status[room.id] === "unlocked";
    if (free(s)) return s;
    if (stack.includes(key)) return null;
    return best((room.rules[0]?.groups ?? []).map(group => () => {
      const ready = meet(s, group, [...stack, key]);
      if (!ready || done(ready) || free(ready)) return ready;
      const looked = step(ready, { type: "look" });
      return looked && (done(looked) || free(looked)) ? looked : null;
    }));
  }
  function go(from: Step, room: Entity, stack: string[]): Step | null {
    let s: Step | null = from;
    const shut = new Set<string>();
    for (let i = 0; i < 80 && s; i++) {
      if (done(s) || s.world.state.current === room.id) return s;
      const here: string = s.world.state.current ?? "";
      const status: Record<string, string> = s.world.state.status;
      const path: string[] | null = index.draft.travel_mode === "edges" ? walk(here, room.id, status, shut) : [room.id];
      if (!path) return null;
      const locked: string | undefined = path.find((id: string) => status[id] !== "unlocked");
      if (!locked) { s = step(s, { type: "move", id: path[0] }); continue; }
      const opened: Step | null = roomAt(locked) ? open(s, roomAt(locked), stack) : null;
      if (opened) s = opened;
      else if (locked === room.id) return null;
      else shut.add(locked);
    }
    return null;
  }
  /** Shortest path that opens as few locked places as possible. */
  function walk(from: string, to: string, status: Record<string, string>, shut: Set<string>) {
    const dist = new Map([[from, 0]]), back = new Map<string, string>(), closed = new Set<string>();
    for (;;) {
      let at: string | undefined;
      dist.forEach((d, id) => { if (!closed.has(id) && (at === undefined || d < dist.get(at)!)) at = id; });
      if (at === undefined) return null;
      if (at === to) break;
      closed.add(at);
      const base = dist.get(at)!;
      for (const next of Array.from(index.adj.get(at) ?? [])) {
        if (shut.has(next)) continue;
        const d = base + (status[next] === "unlocked" ? 1 : 100);
        if (d < (dist.get(next) ?? Infinity)) { dist.set(next, d); back.set(next, at); }
      }
    }
    const path = [to];
    while (path[0] !== from) path.unshift(back.get(path[0])!);
    return path.slice(1);
  }

  const first = startRun(index);
  const start: Step = { world: first.world, turns: [first.turn], places: [roomAt(first.world.state.current)?.name ?? ""], actions: [], spent: false, goals: 0 };
  let spentAll = false;
  /** Characters whose death would stop the endings that keep coming first. */
  const spared = () => {
    const alive = (terms: Term[]) => terms.flatMap(t => t.kind === "npc_alive" ? t.targets : []);
    const terms = Array.from(early.keys()).flatMap(id => id === DEFAULT_VICTORY
      ? index.goals.filter((g, i) => index.draft.objectives?.[i]?.required !== false).map((g): Term => ({ raw: "", kind: "objective", ref: g.id, amount: 0, label: "", targets: [g] }))
      : liveEndings(index).find(e => e.ending.id === id)?.owner?.rules[0].groups.flat() ?? []);
    return Array.from(new Set([...alive(terms), ...terms.flatMap(t => t.targets[0]?.judge === "keep" ? alive(t.targets[0].rules[0].groups.flat()) : [])]));
  };
  for (const solo of [true, false]) for (const shy of [true, false]) {
    mode = { solo, shy };
    left = BUDGET;
    const search = (from: () => Step | null) => best(rule.groups.map(group => () => {
      const first = from();
      let s = first && meet(first, group, [], "ending");
      // An ending is judged after an action, never on the round change itself.
      for (let i = 0; s && !done(s) && i < 2; i++) s = step(s, { type: "look" });
      return s && done(s) ? s : null;
    }));
    let found = search(() => start);
    if (left < 0) spentAll = true;
    if (!found && early.size) {
      left = BUDGET;
      found = best(spared().map(npc => () => search(() => down(start, npc, []))));
    }
    if (found) return { route: { actions: found.actions, turns: found.turns, places: found.places, rounds: found.world.round, goals: found.goals, solo } };
  }
  return { why: early.size ? "試過的走法都會先走到" + Array.from(new Set(early.values())).map(n => "「" + n + "」").join("、") + "，故事就結束了。" :
    late ? "試過的走法都來不及，回合會先用完。" :
    spentAll ? "故事比較複雜，自動找不完。請自己試跑看看。" : "沒有找到走得通的路線。請檢查條件，或自己試跑看看。" };
}

/** Try a few orders of doing things. All of them when there are few. */
function orders<T>(list: T[]): T[][] {
  if (list.length < 2) return [list];
  if (list.length > 3) return [list, [...list].reverse()];
  return list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [x, ...rest]));
}
