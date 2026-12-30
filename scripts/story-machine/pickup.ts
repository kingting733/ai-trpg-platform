// Can a player get each item by saying it the ordinary way? The walk-through
// assumes players always say exactly the right thing; they do not. This says
// the plainest sentence for every 取得方式 and asks the game's own matcher.
import { clueWays } from "@/lib/game/clue-way";
import { initLocationState, needsForce, performedClues, type LocationGraph } from "@/lib/game/locations";
import type { NpcRef } from "@/lib/game/npc";

export function pickupWarnings(graph: LocationGraph, roster: NpcRef[]): string[] {
  const out: string[] = [];
  for (const node of graph.nodes) for (const ev of node.evidence) {
    const ways = clueWays(ev.how);
    if (!ways.length) continue; // already reported: no how at all
    const holder = roster.filter((n) => n.name && ev.how.includes(n.name)).sort((a, b) => b.name.length - a.name.length)[0];
    // Everything else about the item is taken as met: only the wording is tested.
    const state = initLocationState(graph);
    state.current = node.id;
    state.evidence_found = ways.flatMap((w) => w.show ? graph.nodes.flatMap((n) => n.evidence).filter((x) => x.id !== ev.id && x.name.includes(w.show)).map((x) => x.id) : []);
    const open: LocationGraph = { ...graph, nodes: graph.nodes.map((n) => n !== node ? n : { ...n, evidence: n.evidence.map((e) => e === ev ? { ...e, when: [] } : e) }) };
    const gets = (text: string, here: boolean) => {
      const ctx = { round: 999, progress: {}, roster, npcsHere: here && holder ? [holder.id ?? holder.name] : [] };
      return performedClues(text, open, state, node.id, ctx).some((e) => e.id === ev.id) || needsForce(text, open, state, node.id, ctx);
    };
    const ok = ways.some((w) => {
      if (w.kind === "ask") {
        const from = holder?.name ?? w.from;
        return (!!w.show && gets(`我把${w.show}拿給${from}看`, true)) || gets(`我向${from}拿${w.object}`, true) || gets(`我從${from}拿${w.object}`, true);
      }
      if (w.kind === "use") return gets(`我在${w.object}${w.act}`, true);
      return !!w.object && gets(w.force ? `我試著撬開${w.object}` : `我看看${w.object}`, !w.whileAway);
    });
    if (ok) continue;
    const twin = node.evidence.find((x) => x !== ev && ways.some((w) => w.object && clueWays(x.how).some((y) => y.object === w.object)));
    out.push(`證物「${ev.name}」（${node.name}）用平常的說法拿不到，玩家要一字不差照著「${ev.how}」打，或擲骰成功、或由 GM 判斷才行。${
      twin ? `它和「${twin.name}」要處理的是同一樣東西，系統分不出來——各寫一個不同的物件。`
        : "how 改成一個動作加一個看得到的東西（例：翻看桌上的帳本），或「向某人拿某物」（用 NPC 的正式名字）。"}`);
  }
  return out;
}
