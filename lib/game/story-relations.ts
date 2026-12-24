import { buildAdjacency, coerceLocationGraph, entryNodeOf, GRAPH_CAPS, initLocationState, type LocationGraph } from "./locations";
import { resolveNpc, type NpcRef } from "./npc";
import { coerceEndings, type ScenarioEnding } from "./endings";
import type { ScenarioObjective } from "./objectives-def";
import { goalJudge } from "./objective-rules";

export type StoryDraft = Partial<LocationGraph> & {
  npcs?: (NpcRef & { knowledge?: { topic: string; info?: string; when?: string[][] }[] })[];
  objectives?: ScenarioObjective[];
  endings?: ScenarioEnding[];
  roundLimit?: number;
};

export const kinds = {
  room: "地點", region: "區域", evidence: "證物", npc: "角色",
  event: "事件", objective: "目標", ending: "結局",
};
export type Kind = keyof typeof kinds;
export type Link = { label: string; target?: Entity };
export type Term = {
  raw: string; kind: string; ref: string; amount: number;
  label: string; targets: Entity[];
};
export type Entity = {
  key: string; kind: Kind; name: string; id: string;
  rules: { label: string; place?: Entity; groups: Term[][] }[];
  inside: Link[]; outgoing: Link[]; incoming: Link[];
  region?: Entity;
  /** Room that is open from the first turn, so it needs no unlock rule. */
  open?: boolean;
  /** Objective the server completes ("auto"), must allow first ("gate"), or checks at the end ("keep"). Absent: the AI alone. */
  judge?: "auto" | "gate" | "keep";
  /** Draft row, so an event (which has no id) can be followed when rows move. */
  row?: unknown;
};

function clean(s?: string) {
  return typeof s === "string" ? s.trim() : "";
}

// Keep draft rows (including incomplete ones) separate from the playable graph.
export function buildStoryRelations(draft: StoryDraft) {
  const { nodes = [], containers = [], npcs = [], npc_encounters = [], objectives = [], endings = [] } = draft;
  const graph = coerceLocationGraph(draft);
  const items: Entity[] = [];
  const names = new Map<string, number>();
  const keys = new Map<string, number>();
  function add(kind: Kind, title?: string, ref?: string): Entity {
    const id = clean(ref);
    const base = clean(title) || "未命名" + kinds[kind];
    const count = (names.get(kind + ":" + base) ?? 0) + 1;
    names.set(kind + ":" + base, count);
    const name = count === 1 ? base : base + "（" + count + "）";
    const prefix = kind + ":" + id;
    const key = prefix + ":" + (keys.get(prefix) ?? 0);
    keys.set(prefix, (keys.get(prefix) ?? 0) + 1);
    const item: Entity = { kind, id, key, name, inside: [], outgoing: [], incoming: [], rules: [] };
    items.push(item);
    return item;
  }
  const regions = containers.map(c => add("region", c.name, c.id));
  const rooms = nodes.map(n => add("room", n.name, n.id));
  const actors = npcs.map(n => add("npc", n.name, n.id));
  const goals = objectives.map(o => add("objective", o.text, o.id));
  const find = (list: Entity[], id?: string) => list.find(x => x.id && x.id === clean(id));
  function actor(id: string) {
    const resolved = resolveNpc(clean(id), npcs);
    return resolved && actors[npcs.indexOf(resolved)];
  }
  const named = rooms.filter((r, i) => r.id && clean(nodes[i].name));
  const playable = graph?.nodes.map(n => find(named, n.id)!) ?? [];
  const room = (id?: string) => find(playable, id) ?? find(rooms, id);
  const start = graph ? room(initLocationState(graph).current ?? "") : undefined;
  const evidence: Entity[] = [];
  const tagged = new Map<string, Entity[]>();
  function place(item: Entity, at?: Entity, label = "") {
    item.inside.push({ label: at ? label || "位於" : "找不到指定的地點或區域", target: at });
    if (!at) return;
    item.region ??= at.kind === "region" ? at : at.region;
    if (!at.inside.some(l => l.target === item)) at.inside.push({ label: kinds[item.kind], target: item });
  }
  nodes.forEach((n, i) => {
    const r = rooms[i];
    if (n.container) place(r, find(regions, n.container), "所屬區域");
    (n.evidence ?? []).forEach((e, row) => {
      const item = add("evidence", clean(e.name) === clean(e.id) ? "" : e.name, e.id);
      evidence.push(item);
      place(item, r);
      if (row >= GRAPH_CAPS.evidence_per_node) {
        item.incoming.push({ label: "超過每個地點 " + GRAPH_CAPS.evidence_per_node + " 件的上限，遊戲中不會出現" });
        return;
      }
      item.incoming.push({ label: "搜索地點", target: r });
      for (const tag of Array.from(new Set((e.tags ?? []).map(clean).filter(Boolean)))) {
        if (!tagged.has(tag)) tagged.set(tag, []);
        tagged.get(tag)!.push(item);
      }
    });
  });

  const adj = graph?.travel_mode === "edges" ? buildAdjacency(graph) : new Map<string, Set<string>>();
  if (graph) for (const region of regions) {
    const entry = room(entryNodeOf(graph, region.id)?.id);
    if (entry) region.incoming.push({ label: "入口", target: entry });
  }
  adj.forEach((destinations, from) => destinations.forEach(to => {
    const a = room(from), b = room(to);
    a?.outgoing.push({ label: "路徑通往", target: b });
    b?.incoming.push({ label: "可從這裡前往", target: a });
  }));

  function rule(owner: Entity, label: string, when?: string[][], at?: Entity) {
    const groups = (Array.isArray(when) ? when : []).map(g => (Array.isArray(g) ? g : [g]).map(clean).filter(Boolean))
      .filter(g => g.length).map(g => g.map((raw): Term => {
        // Endings preserve colons inside a reference. Map rules split every field.
        const [kind, first = "", value] = raw.split(":");
        const rest = raw.slice(kind.length + 1);
        const pair = kind === "after" || kind === "count";
        const sep = rest.lastIndexOf(":");
        const ending = owner.kind === "ending" || owner.kind === "objective";
        const ref = ending ? (pair ? rest.slice(0, sep) : rest) : first;
        const amount = Number(pair ? (ending ? (sep < 0 ? undefined : rest.slice(sep + 1)) : value) : ref);
        let target: Entity | undefined;
        let text = "無法辨認的條件";
        switch (kind) {
          case "visit": target = room(ref); text = "到過"; break;
          case "after": target = room(ref); text = "首次到達後已過 " + amount + " 回合，地點為"; break;
          case "item": target = find(evidence, ref); text = "取得"; break;
          case "objective": target = find(goals, ref); text = "完成"; break;
          case "npc_alive": target = actor(ref); text = "仍在世"; break;
          case "npc_dead": target = actor(ref); text = "已死亡"; break;
          case "round": text = "第 " + amount + " 回合起"; break;
          case "count": text = "以下證物取得 " + amount + " 件即可"; break;
        }
        if ((pair || kind === "round") && !Number.isFinite(amount)) text = "數量未填妥";
        const targets = kind === "count" ? tagged.get(ref) ?? [] : target ? [target] : [];
        for (const t of targets) {
          if (!t.outgoing.some(l => l.target === owner && l.label === label))
            t.outgoing.push({ label, target: owner });
        }
        return { raw, kind, ref, amount, targets, label: text };
      }));
    owner.rules.push({ label, groups, place: at });
  }

  nodes.forEach((n, i) => {
    const r = rooms[i];
    r.open = r === start || n.initial === "unlocked";
    if (r.open) r.incoming.unshift({ label: r === start ? "起點，開場即可進入" : "開場已解鎖" });
    else if (n.initial === "discovered") r.incoming.unshift({ label: "開場看得見，仍需解鎖" });
    if (graph?.travel_mode === "free") r.incoming.push({ label: "解鎖後可自由前往" });
    rule(r, "解鎖地點", n.unlock);
    for (const id of n.discovers ?? []) {
      const dest = room(id);
      // The engine only reveals rooms that are still hidden.
      if (dest && nodes[rooms.indexOf(dest)].initial !== "hidden") continue;
      r.outgoing.push({ label: dest ? "讓玩家發現" : "找不到要讓玩家發現的地點", target: dest });
      dest?.incoming.push({ label: "到過這裡就能發現，仍需解鎖", target: r });
    }
  });
  for (const p of draft.npc_placements ?? []) {
    const npc = actor(p.npc);
    const at = room(p.at);
    if (!npc) { at?.inside.push({ label: "找不到指定的角色" }); continue; }
    place(npc, at, "出沒地點");
    rule(npc, "角色出現", p.when, at);
  }
  actors.forEach((npc, i) => {
    // Old drafts can hold odd shapes. The game skips topics without an answer.
    const topics = npcs[i].knowledge;
    for (const k of Array.isArray(topics) ? topics : []) if (clean(k?.topic) && clean(k.info)) rule(npc, "可詢問「" + clean(k.topic) + "」", k.when);
  });
  const events = npc_encounters.map((e, i) => {
    const npc = actor(e.npc);
    const event = add("event", (npc?.name ?? "未指定角色") + "的事件（第 " + (i + 1) + " 則）");
    event.row = e;
    rule(event, "觸發事件", e.when);
    if (e.delay && e.delay > 0) event.incoming.push({ label: "條件成立後再等 " + Math.floor(e.delay) + " 回合" });
    if (e.at) place(event, room(e.at) ?? find(regions, e.at));
    else event.inside.push({ label: "不限地點" });
    event.outgoing.push({ label: npc ? "讓角色出現（若仍在世）" : "找不到指定角色", target: npc });
    npc?.incoming.push({ label: "透過事件出現", target: event });
    return event;
  });
  goals.forEach((goal, i) => {
    const row = objectives[i], judge = goalJudge(row);
    if (judge === "ai") return;
    goal.judge = judge;
    const at = judge === "keep" ? undefined : room(row.at) ?? find(regions, row.at);
    rule(goal, judge === "auto" ? "自動完成" : judge === "keep" ? "必須維持到最後" : "符合後交給 AI 判斷", row.when, at);
    if (judge === "keep" || !clean(row.at)) return;
    goal.incoming.push({ label: at ? "要在這裡" : "找不到指定的地點或區域", target: at });
    at?.outgoing.push({ label: "在這裡才能完成", target: goal });
  });
  const finales = endings.map(e => {
    const end = add("ending", e.name, e.id);
    rule(end, "達成結局", e.condition);
    return end;
  });
  const victory = coerceEndings(endings).some(e => e.type === "victory" && e.condition.length);
  const winnable = objectives.some(o => o.required !== false && clean(o.text) && goalJudge(o) !== "keep");
  if (!victory && winnable) goals.forEach((goal, i) => {
    if (objectives[i].required !== false && clean(objectives[i].text)) goal.outgoing.push({ label: "完成所有必要目標後，達成預設勝利" });
  });
  const unused = evidence.filter(e => !e.outgoing.length);
  return { items, rooms, playable, actors, goals, events, finales, evidence, unused, start, graph, adj, victory, winnable, draft };
}

export type StoryIndex = ReturnType<typeof buildStoryRelations>;
