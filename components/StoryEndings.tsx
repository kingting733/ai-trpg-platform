"use client";

import { useMemo, useRef } from "react";
import { Check, CircleDashed, DoorOpen, Eye, Flag, Footprints, Hourglass, LockOpen, Package, Pencil, Play, Plus, Skull, X, Zap } from "lucide-react";
import type { Entity, StoryIndex, Term } from "@/lib/game/story-relations";
import type { StoryCheck } from "@/lib/game/story-checks";
import { goalDecider, ruleText, termText } from "@/lib/game/story-round";
import { planEndings, type Route } from "@/lib/game/story-route";
import type { Action, Note } from "@/lib/game/story-run";
import { card } from "./WorldBoard";

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";
const button = focus + " inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ";
const heading = "font-medium text-gold";
type Line = { Icon: typeof Check; text: string; hint?: string; result?: boolean };
type Stop = { place: string; from: number; lines: Line[] };

const results: Partial<Record<Note["icon"], typeof Check>> = { unlock: LockOpen, see: Eye, event: Zap, goal: Check };

/** Fold a route into places, with what to do in each. Waiting is one line however long it takes. */
function stops(index: StoryIndex, route: Route): Stop[] {
  const list: Stop[] = [];
  let waited = false;
  const how = (id: string) => index.draft.nodes?.flatMap(n => n.evidence ?? []).find(e => e.id === id)?.how;
  route.turns.forEach((turn, i) => {
    const action = i ? route.actions[i - 1] : undefined;
    if (action?.type === "look") waited = true;
    else if (action && action.type !== "round") waited = false;
    if (!action || action.type === "move") list.push({ place: route.places[i], from: turn.round, lines: [] });
    const { lines } = list[list.length - 1];
    if (action?.type === "find") lines.push({ Icon: Package, text: turn.title, hint: how(action.id) || undefined });
    if (action?.type === "down") lines.push({ Icon: Skull, text: "擊倒" + turn.title.replace(/倒下$/, ""), hint: "正式遊戲要打贏才行" });
    if (action?.type === "goal") lines.push({ Icon: Check, text: turn.title, hint: "正式遊戲由 AI 看劇情判斷" });
    if (waited && action && ["look", "round"].includes(action.type)) {
      const text = "留在這裡，等到第 " + turn.round + " 回合";
      const last = lines[lines.length - 1];
      if (last?.Icon === Hourglass) last.text = text;
      else if (action.type === "round") lines.push({ Icon: Hourglass, text });
    }
    for (const n of turn.notes) if (results[n.icon]) lines.push({ Icon: results[n.icon]!, text: n.text, hint: n.why, result: true });
  });
  return list;
}

/** Where the thing in a condition can be found, or who decides it. */
function whereabouts(term: Term) {
  const room = (e: Entity) => e.inside.find(l => l.target?.kind === "room")?.target;
  const [first] = term.targets;
  switch (term.kind) {
    case "item": return first && room(first) ? "在「" + room(first)!.name + "」" : "";
    case "count": return term.targets.map(t => t.name + (room(t) ? "在「" + room(t)!.name + "」" : "")).join("、");
    case "visit": case "after": return !first ? "" : first.open ? "開場就能進入" : "解鎖方式：" + (first.rules[0]?.groups.length ? ruleText(first.rules[0]) : "沒有設定，所以進不去");
    case "objective": return first ? goalDecider(first) : "";
    case "npc_dead": return "要在戰鬥中打贏";
    default: return "";
  }
}

type Props = {
  index: StoryIndex; checks: StoryCheck[]; picked: string;
  onPick: (id: string) => void; onEdit: (ending?: Entity) => void; onTry: (actions: Action[]) => void;
};

/** Can the story be finished, and how? Routes are walked with the live game's rules. */
export function StoryEndings({ index, checks, picked, onPick, onEdit, onTry }: Props) {
  const plans = useMemo(() => planEndings(index, checks.filter(c => c.level === "problem")), [index, checks]);
  const detail = useRef<HTMLElement>(null);
  function pick(id: string) {
    onPick(id);
    // On a phone the answer sits below the list.
    if (window.innerWidth < 768) requestAnimationFrame(() => detail.current?.scrollIntoView({ block: "start" }));
  }
  if (!plans.length) return <div className={card + " py-12 text-center text-sm text-slate-300"}>
    <p>{index.graph ? "還沒有結局。玩家要達成什麼，故事才算結束？" : "要先有一個地點，才能找出走到結局的路。"}</p>
    <button type="button" className={button + "mt-3 bg-gold-dim text-gold"} onClick={() => onEdit()}><Plus size={16} />{index.graph ? "前往設定結局" : "新增地點"}</button>
  </div>;
  const plan = plans.find(p => p.id === picked || p.owner?.key === picked) ?? plans[0];
  const { route, rule, owner } = plan;
  const limit = index.draft.roundLimit;
  const good = plans.filter(p => p.route).length;

  return <div className="grid items-start gap-4 text-sm text-slate-200 [overflow-wrap:anywhere] md:grid-cols-[280px_minmax(0,1fr)]">
    <section>
      <p className="mb-2 text-slate-300">{plans.length} 個結局，{good === plans.length ? "都找到走法" : good ? "其中 " + good + " 個找到走法" : "都沒有找到走法"}</p>
      <div className="space-y-2">{plans.map(p => <button type="button" key={p.id} aria-pressed={p === plan} onClick={() => pick(p.id)}
        className={focus + " block w-full rounded-xl border p-3 text-left " + (p === plan ? "border-gold bg-gold-dim" : "border-surface-border bg-surface-card hover:border-gold")}>
        <span className="block text-base font-medium text-slate-100">{p.name}</span>
        <span className={"mt-1 flex items-center gap-1.5 " + (!p.route ? "text-rose-300" : p.route.solo ? "text-emerald-300" : "text-gold")}>
          {p.route ? <Check size={15} className="shrink-0" /> : <X size={15} className="shrink-0" />}
          {!p.route ? "沒有找到走法" : p.route.solo ? "走得到，約 " + p.route.rounds + " 回合" : "要多人分頭才來得及"}</span>
      </button>)}</div>
    </section>
    <article ref={detail} className={card + " scroll-mt-20 !p-4"}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-serif text-lg font-semibold text-gold">怎麼走到「{plan.name}」</h2>
        {owner && <button type="button" className={button + "text-gold hover:bg-surface-hover"} onClick={() => onEdit(owner)}><Pencil size={14} />修改這個結局</button>}
      </div>

      <h3 className={heading + " mt-4"}>需要什麼</h3>
      {!owner && <p className="mt-1 text-slate-300">你還沒有設定勝利結局，所以完成所有必要目標就算勝利。</p>}
      {rule!.groups.map((group, i) => <div key={i}>
        {i > 0 && <p className="mt-2 text-gold">或是</p>}
        <ul className="mt-1 space-y-2">{group.map((term, j) => {
          const where = whereabouts(term);
          return <li key={j} className="rounded-lg bg-surface-dark px-3 py-2">{termText(term)}{where && <span className="block text-slate-400">{where}</span>}</li>;
        })}</ul>
      </div>)}

      <h3 className={heading + " mt-5"}>{route ? "走得到的一種走法" : "為什麼走不到"}</h3>
      {!route ? <p className="mt-1 leading-6 text-rose-300">{plan.why}</p> : <>
        <p className="mt-1 leading-6 text-slate-300">{route.solo ? "每回合做一件事，約 " + route.rounds + " 回合" + (limit && limit > 0 ? "（上限 " + limit + " 回合）" : "") + "。" :
          "每回合只做一件事會來不及（上限 " + limit + " 回合），要多人分頭行動。"}
          不一定最快。搜索、戰鬥和目標都先當作成功。</p>
        <ol className="mt-3 space-y-0">{stops(index, route).map((stop, i, all) => <li key={i} className="relative flex gap-3 pb-4">
          {i < all.length - 1 && <span aria-hidden className="absolute bottom-0 left-[13px] top-7 w-px bg-gold-dim" />}
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-gold-dim bg-surface-dark tabular-nums text-gold">{i + 1}</span>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="font-medium text-slate-100">{stop.place}{route.solo && <span className="ml-2 font-normal text-slate-400">第 {stop.from} 回合</span>}</p>
            {stop.lines.map(({ Icon, text, hint, result }, j) => <div key={j} className={"mt-1.5 flex gap-2 leading-6 " + (result ? "pl-6 text-slate-400" : "")}>
              <Icon size={15} className={"mt-1 shrink-0 " + (result ? "" : "text-gold")} />
              <p>{text}{hint && <span className="block text-slate-400">{hint}</span>}</p></div>)}
          </div>
        </li>)}
          <li className="flex items-center gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold text-surface-dark"><Flag size={14} /></span>
            <p className="font-serif text-base text-gold">{plan.name}</p></li>
        </ol>
        <button type="button" className={button + "mt-4 bg-gold font-medium text-surface-dark hover:bg-gold-light"} onClick={() => onTry(route.actions)}><Play size={15} />用試跑看每一步</button>
      </>}
    </article>
  </div>;
}
