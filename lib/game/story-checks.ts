import type { Entity, StoryIndex, Term } from "./story-relations";
import { goalJudge } from "./objective-rules";
import { act, DEFAULT_VICTORY, startRun } from "./story-run";

/** `broken`: no player can ever get there, so the scenario may not be submitted. */
export type StoryCheck = { level: "problem" | "hint"; text: string; target: Entity; broken?: true };

export function checkStory(index: StoryIndex): StoryCheck[] {
  const { graph, draft, start, playable, adj, events, actors, goals, evidence, finales } = index;
  const limit = draft.roundLimit && draft.roundLimit > 0 ? draft.roundLimit : Infinity;
  const checks: StoryCheck[] = [];
  function report(target: Entity, text: string, level: StoryCheck["level"] = "problem", broken = false) {
    checks.push({ target, level, text: "「" + target.name + "」" + text, ...(broken ? { broken } : {}) });
  }
  const dead = (target: Entity, text: string) => report(target, text, "problem", true);
  for (const item of index.items) {
    const lost = item.rules.some(r => r.groups.some(g => g.some(t =>
      ["objective", "npc_alive", "npc_dead"].includes(t.kind) && !t.targets.length)));
    if (lost) report(item, "的條件指向找不到的目標或角色，請確認。", "hint");
  }
  for (const item of index.items) for (const rule of item.rules) {
    rule.groups.forEach((group, i) => {
      const seen = new Set<string>();
      for (const t of group) {
        if (seen.has(t.raw)) {
          report(item, "的「" + rule.label + "」條件裡，「" + t.label + t.targets.map(x => x.name).join("、") +
            "」寫了兩次" + (rule.groups.length > 1 ? "（第 " + (i + 1) + " 組）" : "") + "。可能是選錯了，請檢查。");
          break;
        }
        seen.add(t.raw);
      }
    });
  }

  // Lower bounds only. Allow simultaneous exploration, instant searches and
  // completed objectives. A later pass can improve a time via a different route.
  const visits = new Map<string, number>();
  const found = new Map<string, number>();
  // Objectives with rules of their own. One the AI decides could be done at once.
  const wins = new Map<string, number>();
  const nodes = graph?.nodes ?? [];
  const proofs = nodes.flatMap(n => n.evidence);
  const visit = (id: string) => visits.get(id) ?? Infinity;
  const item = (id: string) => found.get(id) ?? Infinity;
  function earliest(t: Term, reader: Entity) {
    const { kind, ref, amount } = t;
    if (!t.raw.includes(":")) return Infinity;
    switch (kind) {
      case "visit": return visit(ref);
      case "after": return Math.max(visit(ref), visit(ref) + Math.ceil(amount));
      case "item": return item(ref);
      case "count": {
        if (!ref || !Number.isFinite(amount) || !graph) return Infinity;
        if (amount <= 0) return 1;
        return proofs.filter(e => e.tags.includes(ref)).map(e => item(e.id))
          .sort((a, b) => a - b)[Math.ceil(amount) - 1] ?? Infinity;
      }
      case "round": return Math.max(1, Math.ceil(amount));
      // Only an ending can read a goal that has to hold until the end.
      case "objective": return t.targets[0]?.judge === "keep" && reader.kind !== "ending" ? Infinity : t.targets[0]?.judge ? wins.get(ref) ?? Infinity : 1;
      case "npc_alive": case "npc_dead": return reader.kind === "ending" || reader.kind === "objective" ? 1 : Infinity;
      default: return Infinity;
    }
  }
  function time(t: Term, reader: Entity) {
    const round = earliest(t, reader);
    return Number.isNaN(round) ? Infinity : round;
  }
  function ready(x: Entity) {
    return Math.min(...x.rules[0].groups.map(group =>
      Math.max(...group.map(t => time(t, x)))));
  }
  const within = (at: string) => Math.min(...nodes.filter(n => n.id === at || n.container === at).map(n => visit(n.id)));
  const finish = (goal: Entity) => Math.max(goal.rules[0].place ? within(goal.rules[0].place.id) : 1,
    goal.rules[0].groups.length ? ready(goal) : 1);
  const possible = (round: number) => Number.isFinite(round) && round <= limit;
  function approach(id: string) {
    if (id === start?.id || graph?.travel_mode === "free") return 1;
    let best = Infinity;
    visits.forEach((round, from) => {
      if (adj.get(from)?.has(id)) best = Math.min(best, round);
    });
    return best;
  }
  let changed = true;
  while (changed) {
    changed = false;
    nodes.forEach((n, i) => {
      // Discovery changes visibility only. Even a discovered room needs an unlock.
      const at = Math.max(approach(n.id), n.initial === "unlocked" ? 1 : ready(playable[i]));
      if (!possible(at) || at >= visit(n.id)) return;
      changed = true;
      visits.set(n.id, at);
      for (const e of n.evidence) found.set(e.id, Math.min(at, item(e.id)));
    });
    for (const goal of goals) if (goal.judge) {
      const at = finish(goal);
      if (!possible(at) || at >= (wins.get(goal.id) ?? Infinity)) continue;
      changed = true;
      wins.set(goal.id, at);
    }
  }

  function reason(x: Entity) {
    const why = x.rules[0].groups.map(group => {
      const t = group.find(term => !possible(time(term, x)));
      if (!t) return "";
      const name = t.targets[0]?.name;
      if (Number.isFinite(time(t, x))) return "最早要到第 " + time(t, x) + " 回合，已超過上限";
      if (t.kind === "count" && Number.isFinite(t.amount)) return "可取得的證物不足 " + t.amount + " 件";
      if (name && t.kind === "item") return "拿不到「" + name + "」";
      if (name && (t.kind === "visit" || t.kind === "after")) return "無法先到達「" + name + "」";
      if (t.kind === "objective" && t.targets[0]?.judge === "keep" && x.kind !== "ending") return "「" + name + "」要到故事結束才算數，只有結局能用這個條件";
      if (name && t.kind === "objective") return "無法先完成「" + name + "」";
      return "條件未填妥或找不到指定的項目";
    });
    return Array.from(new Set(why)).join("，另一組則是");
  }

  nodes.forEach((n, i) => {
    if (visits.has(n.id)) return;
    const why = !possible(approach(n.id)) ? "從起點沒有走得到這裡的路徑" :
      !n.unlock.length ? "沒有解鎖條件，發現地點也無法進入" : reason(playable[i]);
    dead(playable[i], "無法進入，因為" + why + "。");
  });
  for (const e of evidence) {
    const r = e.inside[0].target;
    if (r && playable.includes(r) && !visits.has(r.id) && !found.has(e.id))
      report(e, "無法取得，因為進不了「" + r.name + "」。");
  }

  const brought = new Set<Entity>();
  events.forEach((event, i) => {
    const e = draft.npc_encounters![i];
    const at = typeof e.at === "string" ? e.at.trim() : "";
    const arrival = at ? within(at) : 1;
    const armed = ready(event);
    const delay = Number.isFinite(Number(e.delay)) ? Math.max(0, Math.floor(Number(e.delay))) : 0;
    const npc = event.outgoing[0].target;
    if (!event.rules[0].groups.length) report(event, "沒有觸發條件，因此不會發生。");
    else if (typeof e.npc !== "string" || !e.npc.trim()) report(event, "沒有指定角色，因此不會發生。");
    else if (graph && !possible(arrival)) report(event, "不會發生，因為玩家到不了指定地點。");
    else if (Number.isFinite(armed) && armed + delay > limit)
      report(event, "最早在第 " + (armed + delay) + " 回合發生，超過第 " + limit + " 回合的上限。");
    else if (graph && !possible(armed)) report(event, "不會發生，因為" + reason(event) + "。");
    else if (!graph) report(event, "要先新增地點才會發生。", "hint");
    else if (npc) brought.add(npc);
    if (typeof e.beat !== "string" || !e.beat.trim()) report(event, "還沒寫事件內容。", "hint");
  });
  // One turn of doing nothing shows which objectives need nothing from the players.
  const idle = graph ? act(index, startRun(index).world, { type: "look" })?.world : undefined;
  const swap = "如果這是要一直維持的事，請改選「必須維持到最後」。";
  const leads = finales.some(f => f.rules[0].groups.length && possible(ready(f)));
  goals.forEach((goal, i) => {
    const row = draft.objectives![i];
    if (row.judge && goalJudge(row) === "ai") return report(goal, "選了要由程式檢查，但還沒設定條件，所以目前仍由 AI 判斷。");
    if (!goal.judge) {
      if (/活著|存活|生還|不死|別讓|不要讓|不能讓/.test(goal.name)) report(goal, "由 AI 判斷，做到一次就算完成。" + swap, "hint");
      return;
    }
    if (goal.judge === "keep") {
      if (!wins.has(goal.id)) dead(goal, "永遠不會成立，因為" + reason(goal) + "。");
      else if (!goal.outgoing.length && (index.victory || index.winnable || row.required === false)) report(goal, "沒有任何結局用到，所以做不到也不會有影響。", "hint");
      else if (!index.victory && !leads && limit === Infinity) report(goal, "一旦失敗，故事就沒有辦法結束。請加一個失敗結局或回合上限。", "hint");
      return;
    }
    if (row.at && !goal.rules[0].place) dead(goal, "永遠不會完成，因為找不到指定的地點或區域。");
    else if (!wins.has(goal.id)) dead(goal, "永遠不會完成，因為" +
      (goal.rules[0].place && !possible(within(goal.rules[0].place.id)) ? "無法先到達「" + goal.rules[0].place.name + "」" : reason(goal)) + "。");
    else if (goal.judge === "auto" && idle?.progress[goal.id]?.done) {
      const won = idle.ended?.id === DEFAULT_VICTORY;
      report(goal, "一開場就會自動完成" + (won ? "，故事會在第一回合直接勝利。" : "，請確認條件。") +
        (goal.rules[0].groups.some(g => g.some(t => t.kind === "npc_alive")) ? swap : ""), won ? "problem" : "hint");
    }
  });
  const kept = goals.find((g, i) => g.judge === "keep" && draft.objectives![i].required !== false);
  if (kept && !index.victory && !index.winnable) report(kept, "必須維持到最後，但沒有其他必要目標或勝利結局，所以玩家永遠贏不了。");
  for (const end of finales) {
    if (!end.rules[0].groups.length) report(end, "沒有達成條件，因此不會出現。");
    else if (!possible(ready(end))) dead(end, "無法達成，因為" + reason(end) + "。");
  }
  if (index.victory) goals.forEach((goal, i) => {
    if (goal.judge !== "keep" && draft.objectives![i].required !== false && !goal.outgoing.length)
      report(goal, "是必要目標，但已有勝利結局，完成這個目標不會影響任何規則。", "hint");
  });
  for (const npc of actors) {
    if (!npc.inside.some(l => l.target) && !brought.has(npc))
      report(npc, "沒有出沒地點，也沒有事件讓這個角色出現。", "hint");
  }
  const { unused } = index;
  if (unused.length) checks.push({ level: "hint", target: unused[0],
    text: "共有 " + unused.length + " 件證物沒有用在任何條件中。" });
  return checks;
}
