"use client";

import { useMemo } from "react";
import { ArrowRight, Check, CircleDashed, DoorOpen, Eye, Flag, Footprints, Hourglass, LockOpen, Package, Plus, RotateCcw, Skull, Undo2, Zap } from "lucide-react";
import type { StoryIndex } from "@/lib/game/story-relations";
import { readWorld, replay, type Action, type Note } from "@/lib/game/story-run";
import { CheckList, GoalRule, WorldBoard, card } from "./WorldBoard";

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";
const button = focus + " inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm disabled:opacity-40 ";
const choice = button + "border border-white/15 bg-surface-hover hover:border-gold hover:text-gold";
const label = "mb-2 text-sm text-slate-400";
const icons: Record<Note["icon"], typeof Check> = {
  move: Footprints, see: Eye, unlock: LockOpen, item: Package, event: Zap, down: Skull, goal: Check, round: Hourglass, ending: Flag, none: CircleDashed,
};

type Props = { index: StoryIndex; actions: Action[]; onActions: (next: Action[]) => void; onAddRoom: () => void };

/** Walk through the draft with the live game's own rules. No AI, no saving. */
export function StoryTestRun({ index, actions, onActions, onAddRoom }: Props) {
  const run = useMemo(() => index.graph ? replay(index, actions) : null, [index, actions]);
  const view = useMemo(() => run && readWorld(index, run.world), [index, run]);
  if (!run || !view) return <div className={card + " py-12 text-center text-sm text-slate-300"}>
    <p>要先有一個地點，才能試跑。</p>
    <button type="button" className={button + "mt-3 bg-gold-dim text-gold"} onClick={onAddRoom}><Plus size={16} />新增地點</button>
  </div>;

  const { world, turns, kept } = run;
  const { here, rooms, goals } = view;
  const ended = world.ended;
  const limit = index.draft.roundLimit;
  const go = (action: Action) => onActions([...kept, action]);
  const open = rooms.filter(r => r.reachable);
  const locked = rooms.filter(r => r.blocked);
  const items = here?.items.filter(i => !i.found) ?? [];
  const people = view.people.filter(p => !p.dead && (p.loose || (here && p.node === here.id)));
  const waiting = goals.filter(g => g.askable);
  const held = goals.filter(g => !g.done && !g.askable && !g.kept);
  const lasting = goals.filter(g => g.kept);

  return <div className="space-y-6 text-sm text-slate-200">
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className={card + " !p-4"}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto min-w-0 basis-full sm:basis-0 sm:grow">
            <span className="block text-xs text-slate-400">第 {world.round} 回合{limit && limit > 0 ? "，共 " + limit + " 回合" : ""}</span>
            <span className="font-serif text-lg font-semibold text-gold">玩家在「{here?.room.name ?? "未知地點"}」</span>
          </h2>
          <button type="button" className={button + "text-slate-300 hover:text-gold"} disabled={!kept.length} onClick={() => onActions(kept.slice(0, -1))}><Undo2 size={15} />上一步</button>
          <button type="button" className={button + "text-slate-300 hover:text-gold"} disabled={!kept.length} onClick={() => onActions([])}><RotateCcw size={15} />重來</button>
        </div>
        {ended ? <div role="status" className="mt-4 rounded-lg border border-gold bg-gold-dim p-4">
          <p className="font-serif text-lg text-gold-light">故事結束：{ended.name}</p>
          <p className="mt-1 text-slate-200">按「上一步」可以換個選擇，按「重來」從頭開始。</p>
        </div> : <div className="mt-4 space-y-4">
          <div>
            <p className={label}>去別的地方</p>
            <div className="flex flex-wrap gap-2">{open.map(r => <button type="button" key={r.id} className={choice} onClick={() => go({ type: "move", id: r.id })}>
              <DoorOpen size={15} className="shrink-0" />{r.room.name}</button>)}</div>
            {!open.length && <p className="text-slate-400">現在沒有別的地方可以去</p>}
            {!!locked.length && <details className="mt-2"><summary className={focus + " cursor-pointer py-1 text-slate-300"}>還鎖著的地點（{locked.length}）</summary>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">{locked.map(r => <div key={r.id} className="rounded-lg bg-surface-dark p-2">
                <p className="mb-1">{r.room.name}</p><CheckList check={r.check} empty="沒有設定條件，所以進不去" /></div>)}</div></details>}
          </div>
          {(!!items.length || !!people.length) && <div>
            <p className={label}>在這裡（直接當作成功，不擲骰）</p>
            <div className="flex flex-wrap gap-2">
              {items.map(i => <button type="button" key={i.id} className={choice} title={i.how || undefined} onClick={() => go({ type: "find", id: i.id })}>
                <Package size={15} className="shrink-0" />找到「{i.name}」</button>)}
              {people.map(p => <button type="button" key={p.npc.key} className={choice} onClick={() => go({ type: "down", npc: p.npc.key })}>
                <Skull size={15} className="shrink-0" />擊倒「{p.npc.name}」</button>)}
            </div>
          </div>}
          {!!waiting.length && <div>
            <p className={label}>完成目標（正式遊戲由 AI 看劇情判斷）</p>
            <div className="flex flex-wrap gap-2">{waiting.map(g => <button type="button" key={g.goal.key} className={choice} onClick={() => go({ type: "goal", id: g.goal.id })}>
              <Check size={15} className="shrink-0" />{g.goal.name}</button>)}</div>
          </div>}
          {!!held.length && <details><summary className={focus + " cursor-pointer py-1 text-slate-300"}>條件還沒符合的目標（{held.length}）</summary>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">{held.map(g => <div key={g.goal.key} className="rounded-lg bg-surface-dark p-2">
              <p className="mb-1">{g.goal.name}</p><GoalRule goal={g} /></div>)}</div></details>}
          {!!lasting.length && <div>
            <p className={label}>必須維持到最後的目標</p>
            <div className="grid gap-2 sm:grid-cols-2">{lasting.map(g => <div key={g.goal.key} className="rounded-lg bg-surface-dark p-2">
              <p className="mb-1">{g.goal.name}</p><GoalRule goal={g} /></div>)}</div>
          </div>}
          <div className="flex flex-wrap items-center gap-2 border-t border-surface-border pt-4">
            <button type="button" className={choice} onClick={() => go({ type: "look" })}>留在這裡做別的事</button>
            <button type="button" className={button + "bg-gold font-medium text-surface-dark hover:bg-gold-light"} onClick={() => go({ type: "round" })}>下一回合<ArrowRight size={15} /></button>
            <span className="text-slate-400">正式遊戲中，每位玩家都行動過才換回合。</span>
          </div>
        </div>}
      </section>
      <section className={card + " !p-4"}>
        <h2 className="font-serif text-lg font-semibold text-gold">剛才發生的事</h2>
        <ol aria-live="polite" className="mt-2 max-h-[28rem] divide-y divide-surface-border overflow-y-auto pr-1">
          {[...turns].reverse().map((t, i) => <li key={turns.length - i} className={"py-3 " + (i ? "text-slate-400" : "")}>
            <p className="font-medium">{t.title}<span className="ml-2 text-xs font-normal text-slate-400">第 {t.round} 回合</span></p>
            {t.notes.map((n, j) => { const Icon = icons[n.icon]; return <div key={j} className="mt-1.5 flex gap-2">
              <Icon size={15} className={"mt-0.5 shrink-0 " + (n.icon === "none" || i ? "text-slate-500" : "text-gold")} />
              <p>{n.text}{n.why && <span className="block text-slate-400">{n.why}</span>}</p>
            </div>; })}
          </li>)}
        </ol>
      </section>
    </div>
    <section>
      <h2 className="mb-3 font-serif text-lg font-semibold">整個故事現在的樣子</h2>
      <WorldBoard view={view} />
    </section>
  </div>;
}
