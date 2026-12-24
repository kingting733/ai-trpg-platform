// Pure, client-safe rules for WHO decides that an objective is complete.
//
//   ai    the judge reads the narration (default, and every older scenario)
//   gate  the server's conditions must hold before the judge may complete it
//   auto  the server completes it the moment its conditions hold; no AI
//   keep  must still hold when the story ends ("A stays alive"). It is never
//         marked done while playing: only endings read it, and they read it as
//         it is at that moment. Rooms, events and other objectives never do.
//
// Same condition grammar as endings, plus `at`: the ACTING character must be
// standing in that place (or anywhere in that region) this turn. A reference to
// something that no longer exists never holds, exactly like an ending's.
import { evaluateEndings } from "./endings";
import type { LocationGraph, LocationState } from "./locations";
import type { NpcRef } from "./npc";
import type { ObjectiveJudge, ScenarioObjective } from "./objectives-def";

type Progress = Record<string, { done?: boolean } | undefined>;
export interface GoalContext {
  state: LocationState | null;
  graph: LocationGraph | null;
  npcStates: Record<string, { alive: boolean }>;
  round: number;
  roster: NpcRef[];
  /** Where the acting character stands this turn. */
  node: string | null;
}

/** Who really decides. A rule with nothing filled in is still the AI's call. */
export function goalJudge(o: Pick<ScenarioObjective, "judge" | "when" | "at">): ObjectiveJudge {
  return o.judge && (o.when?.length || (o.at && o.judge !== "keep")) ? o.judge : "ai";
}

export function standsAt(graph: LocationGraph | null, node: string | null, at: string): boolean {
  if (!node) return false;
  return node === at || graph?.nodes.find((n) => n.id === node)?.container === at;
}

/** Do this objective's own conditions hold right now? */
export function goalReady(o: ScenarioObjective, progress: Progress, ctx: GoalContext): boolean {
  if (o.at && o.judge !== "keep" && !standsAt(ctx.graph, ctx.node, o.at)) return false;
  if (!o.when?.length) return true;
  const probe = { id: o.id, name: o.text, type: "neutral" as const, condition: o.when, description: "", priority: 0 };
  return !!evaluateEndings([probe], ctx.state, ctx.graph, ctx.npcStates,
    progress as Record<string, { done?: boolean }>, ctx.round, ctx.roster);
}

/** Ids the server completes now. One completion can satisfy the next, so repeat until nothing changes. */
export function settleGoals(objectives: ScenarioObjective[], progress: Progress, ctx: GoalContext): string[] {
  const known: Progress = { ...progress };
  const done: string[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const o of objectives) {
      if (known[o.id]?.done || goalJudge(o) !== "auto" || !goalReady(o, known, ctx)) continue;
      known[o.id] = { done: true };
      done.push(o.id);
      changed = true;
    }
  }
  return done;
}

/** Progress as an ending must read it: a kept objective counts exactly while it holds. */
export function endingProgress<P extends Progress>(objectives: ScenarioObjective[], progress: P, ctx: GoalContext): P {
  const kept = objectives.filter((o) => goalJudge(o) === "keep");
  if (!kept.length) return progress;
  return { ...progress, ...Object.fromEntries(kept.map((o) => [o.id, { ...progress[o.id], done: goalReady(o, progress, ctx) }])) };
}

/** A kept objective that can never hold again: every way to meet it needs someone who is dead. */
export function goalLost(o: ScenarioObjective, progress: Progress, ctx: GoalContext): boolean {
  if (goalJudge(o) !== "keep") return false;
  return o.when!.every((group) => group.some((term) =>
    term.startsWith("npc_alive:") && !goalReady({ ...o, when: [[term]] }, progress, ctx)));
}

/**
 * What the default victory asks for: every required objective, but only if at
 * least one is something to achieve. Kept ones alone would win on turn one.
 */
export function defaultVictoryIds(objectives: ScenarioObjective[]): string[] {
  const required = objectives.filter((o) => o.required);
  return required.some((o) => goalJudge(o) !== "keep") ? required.map((o) => o.id) : [];
}

/** Unfinished objectives the AI judge may complete on this turn. */
export function judgeableGoals<T extends ScenarioObjective>(objectives: T[], progress: Progress, ctx: GoalContext): T[] {
  return objectives.filter((o) => {
    if (progress[o.id]?.done) return false;
    const judge = goalJudge(o);
    return judge === "ai" || (judge === "gate" && goalReady(o, progress, ctx));
  });
}

/**
 * Join a room's cached objectives with the scenario's current rules. The room
 * row is readable by players, so it never stores the rules themselves.
 */
export function withGoalRules(cached: ScenarioObjective[], defs: ScenarioObjective[]): ScenarioObjective[] {
  return cached.map((o) => {
    const def = defs.find((d) => d.id === o.id);
    return { id: o.id, text: o.text, required: o.required, ...(def ? goalRules(def) : {}) };
  });
}
export function withoutGoalRules(defs: ScenarioObjective[]): ScenarioObjective[] {
  return defs.map(({ id, text, required }) => ({ id, text, required }));
}
function goalRules({ judge, when, at }: ScenarioObjective): Pick<ScenarioObjective, "judge" | "when" | "at"> {
  return { ...(judge ? { judge } : {}), ...(when ? { when } : {}), ...(at ? { at } : {}) };
}
