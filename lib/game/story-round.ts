import type { Entity, StoryIndex, Term } from "./story-relations";

export type Rule = Entity["rules"][number];
export const badges = ["", "還沒到時間", "時間符合，還有其他條件", "時間符合"] as const;

// initLocationState seeds entered_round at 1. Round zero is preview only.
export function threshold(t: Term, start?: Entity) {
  if (!Number.isFinite(t.amount)) return undefined;
  if (t.kind === "round") return Math.max(1, Math.ceil(t.amount));
  if (t.kind === "after" && start && t.targets[0] === start)
    return 1 + Math.max(0, Math.ceil(t.amount));
}

export function groupState(group: Term[], round: number, start?: Entity) {
  let fixed = 0;
  for (const term of group) {
    const at = threshold(term, start);
    if (at === undefined) continue; // Includes waits for an unknown visit.
    if (round < at) return 1;
    fixed++;
  }
  return fixed === 0 ? 0 : fixed === group.length ? 3 : 2;
}

export function ruleTime(rule: Rule, round: number, start?: Entity) {
  // A group with no fixed time is already open to players, so another group's
  // later round must not make the whole rule look too early.
  const rank = (n: number) => {
    const states = rule.groups.map(g => groupState(g, n, start));
    const best = Math.max(0, ...states);
    return best === 1 && states.includes(0) ? 0 : best;
  };
  const state = rank(round);
  return { badge: badges[state], justReady: state >= 2 && state > rank(round - 1) };
}

export function timeline({ items, draft, start }: StoryIndex) {
  const marks = new Set<number>();
  for (const owner of items) for (const rule of owner.rules)
    for (const group of rule.groups) for (const term of group) {
      const at = threshold(term, start);
      if (at !== undefined) marks.add(at);
    }
  const limit = draft.roundLimit ?? 0;
  const max = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : Math.max(10, ...Array.from(marks));
  return { max, ticks: Array.from(marks).filter(n => n <= max).sort((a, b) => a - b) };
}

export function termText(t: Term) {
  const names = t.targets.map(x => "「" + x.name + "」").join("、") || "（找不到指定項目）";
  if (["after", "round", "count"].includes(t.kind) && !Number.isFinite(t.amount)) return "數量未填妥";
  switch (t.kind) {
    case "after": return names + "首次到達後 " + t.amount + " 回合";
    case "count": return "取得以下證物中的 " + t.amount + " 件（" + names + "）";
    case "npc_alive": case "npc_dead": return names + t.label;
    case "objective": return t.targets[0]?.judge === "keep" ? names + "維持到最後" : t.label + names;
    case "visit": case "item": return t.label + names;
    default: return t.label;
  }
}

/** Everything a rule asks for, with the place it must happen in. */
export function goalText(goal: Entity) {
  const [rule] = goal.rules;
  if (!goal.judge || !rule) return "";
  return [rule.place && "人在「" + rule.place.name + "」", rule.groups.length && ruleText(rule)].filter(Boolean).join("，且") || "條件未填妥";
}
/** Who decides that an objective is complete. */
export function goalDecider(goal: Entity) {
  return goal.judge === "keep" ? "程式判定，故事結束時仍要符合：" + goalText(goal)
    : goal.judge === "auto" ? "程式判定，條件達成就自動完成：" + goalText(goal)
    : goal.judge === "gate" ? "要先符合：" + goalText(goal) + "。符合後由 AI 看劇情判斷" : "由 AI 看劇情判斷";
}

export function ruleText(rule: Pick<Rule, "groups">) {
  return rule.groups.map(g => {
    const text = g.map(termText).join(" 且 ");
    return rule.groups.length > 1 && g.length > 1 ? "（" + text + "）" : text;
  }).join(" 或 ");
}
