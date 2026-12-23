"use client";

import { Check as Tick, Flag, Lock, MapPin, Package, UserRound, X } from "lucide-react";
import type { Check, WorldView } from "@/lib/game/story-run";
import { termText } from "@/lib/game/story-round";

export const card = "min-w-0 rounded-xl border border-surface-border bg-surface-card p-3";
const heading = "mb-2 font-serif text-base font-semibold text-gold";

/** Every condition of a rule, each marked met or missing. */
export function CheckList({ check, empty = "沒有設定條件" }: { check: Check; empty?: string }) {
  if (check.empty) return <p className="text-slate-400">{empty}</p>;
  return <div className="space-y-1 text-sm">
    {check.groups.map((g, i) => <div key={i}>
      {i > 0 && <p className="py-0.5 text-gold">或是</p>}
      <ul className="space-y-0.5">{g.terms.map(({ term, met }, j) => <li key={j} className={"flex gap-1.5 " + (met ? "text-emerald-300" : "text-slate-300")}>
        {met ? <Tick size={14} className="mt-[3px] shrink-0" aria-label="已達成" /> : <X size={14} className="mt-[3px] shrink-0 text-slate-500" aria-label="還沒達成" />}
        <span>{termText(term)}</span>
      </li>)}</ul>
    </div>)}
  </div>;
}

/** Who decides an objective, and what the server still asks for. */
export function GoalRule({ goal: { goal, kept, place, check } }: { goal: WorldView["goals"][number] }) {
  return <div className="text-sm">
    <p className={kept === "lost" ? "text-rose-300" : "text-slate-400"}>{kept === "lost" ? "已失敗，不能挽回" : kept ? "必須維持到最後，故事結束時才算數" : goal.judge === "auto" ? "條件達成就自動完成" : goal.judge === "gate" ? "符合後，由 AI 看劇情判斷" : "由 AI 看劇情判斷"}</p>
    {place && <p className={"flex gap-1.5 " + (place.met ? "text-emerald-300" : "text-slate-300")}>
      {place.met ? <Tick size={14} className="mt-[3px] shrink-0" aria-label="已達成" /> : <X size={14} className="mt-[3px] shrink-0 text-slate-500" aria-label="還沒達成" />}人在「{place.name}」</p>}
    {!!goal.judge && !check.empty && <CheckList check={check} />}
  </div>;
}

/** Where everyone and everything is right now. Spoilers: never show this to players. */
export function WorldBoard({ view }: { view: WorldView }) {
  const { rooms, people, events, goals, endings } = view;
  const loose = people.filter(p => !p.node);
  const labels = { open: "已解鎖", seen: "看得到，還鎖著", hidden: "玩家還不知道" };
  return <div className="space-y-5 text-sm text-slate-200 [overflow-wrap:anywhere]">
    <section>
      <h3 className={heading}>地點</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rooms.map(r => <div key={r.id} className={card + (r.players.length ? " !border-gold" : "")}>
          <div className="flex items-start justify-between gap-2">
            <span className={"font-semibold " + (r.status === "open" ? "text-slate-100" : "text-slate-400")}>{r.room.name}</span>
            <span className={"shrink-0 text-xs " + (r.status === "open" ? "text-emerald-300" : "text-slate-400")}>
              {r.status !== "open" && <Lock size={11} className="mr-1 inline" />}{labels[r.status]}</span>
          </div>
          <div className="mt-2 space-y-1">
            {r.players.map(p => <p key={p.id} className="flex items-center gap-1.5 text-gold"><MapPin size={14} className="shrink-0" />{p.name}
              {p.hp !== undefined && <span className="text-xs text-slate-300">HP {p.hp} · SAN {p.san}</span>}</p>)}
            {r.people.map(p => <p key={p.npc.key} className={"flex items-center gap-1.5 " + (p.dead ? "text-slate-500" : "")}>
              <UserRound size={14} className="shrink-0" />{p.npc.name}
              {p.dead ? <span className="text-xs">已倒下</span> : p.hostile && <span className="text-xs text-rose-300">敵對</span>}
              {!p.dead && !!p.max && <span className="text-xs text-slate-400">HP {p.hp}/{p.max}</span>}</p>)}
            {r.items.map(i => <p key={i.id} className={"flex items-center gap-1.5 " + (i.found ? "text-slate-500" : "")}>
              <Package size={14} className="shrink-0" />{i.name}<span className="shrink-0 text-xs text-slate-400">{i.found ? "已找到" : "還沒找到"}</span></p>)}
            {!r.players.length && !r.people.length && !r.items.length && <p className="text-xs text-slate-500">沒有人，也沒有證物</p>}
          </div>
          {r.status !== "open" && <div className="mt-2 border-t border-surface-border pt-2">
            <p className="mb-1 text-slate-400">解鎖條件</p><CheckList check={r.check} empty="沒有設定條件，所以進不去" /></div>}
        </div>)}
      </div>
      {!!loose.length && <p className="mt-3 text-slate-300">現在不在任何地點：{loose.map(p => p.npc.name + (p.dead ? "（已倒下）" : p.loose ? "（跟著劇情出現）" : "（還沒登場）")).join("、")}</p>}
    </section>
    <div className="grid gap-5 lg:grid-cols-2">
      <section>
        <h3 className={heading}>接下來的事件</h3>
        {!events.length && <p className="text-slate-400">沒有設定事件</p>}
        <div className="space-y-2">{events.map(e => <div key={e.event.key} className={card + (e.status === "ready" ? " !border-gold" : "")}>
          <p className={e.status === "done" || e.status === "never" ? "text-slate-500" : ""}>{e.event.name}{e.at && <span className="text-slate-400">　地點：{e.at.name}</span>}</p>
          {e.beat && <p className="line-clamp-2 text-slate-400">{e.beat}</p>}
          <p className={"mb-1 " + (e.status === "ready" ? "text-gold" : "text-slate-400")}>{e.note}</p>
          {(e.status === "waiting" || e.status === "ready") && <CheckList check={e.check} />}
        </div>)}</div>
      </section>
      <section>
        <h3 className={heading}>目標與結局</h3>
        <div className="space-y-2">
          {!!goals.length && <ul className={card + " space-y-2"}>{goals.map(g => <li key={g.goal.key} className={"flex gap-1.5 " + (g.done ? "text-emerald-300" : "")}>
            {g.done ? <Tick size={15} className="mt-0.5 shrink-0" aria-label="已完成" /> : g.kept === "holding" ? <Flag size={15} className="mt-0.5 shrink-0 text-gold" aria-label="目前維持中" />
              : <X size={15} className={"mt-0.5 shrink-0 " + (g.kept === "lost" ? "text-rose-300" : "text-slate-500")} aria-label={g.kept === "lost" ? "已失敗" : "未完成"} />}
            <div className="min-w-0">{g.goal.name}{!g.required && <span className="ml-1.5 text-xs text-slate-400">選做</span>}
              {!g.done && <GoalRule goal={g} />}</div></li>)}</ul>}
          {endings.map(e => <div key={e.ending.key} className={card}><p className="mb-1">{e.ending.name}</p><CheckList check={e.check} empty="沒有設定條件，不會出現" /></div>)}
          {!goals.length && !endings.length && <p className="text-slate-400">沒有設定目標或結局</p>}
        </div>
      </section>
    </div>
  </div>;
}
