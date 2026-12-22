"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ClipboardCheck, Flag, List, Map as MapIcon, Pencil, Play, Search } from "lucide-react";
import { buildStoryRelations, kinds, type Entity, type Kind, type Link, type StoryDraft } from "@/lib/game/story-relations";
import { checkStory } from "@/lib/game/story-checks";
import type { Action } from "@/lib/game/story-run";
import { ruleText } from "@/lib/game/story-round";
import { StoryEndings } from "./StoryEndings";
import { emptyMemory, StoryMap } from "./StoryMap";
import { StoryTestRun } from "./StoryTestRun";

type Props = StoryDraft & { active: boolean; onEdit: (tab: "world" | "gm", place?: string) => void; onReturn: () => void };
const panel = "rounded-xl border border-surface-border bg-surface-card p-3 min-w-0";
const control = "rounded-md bg-surface-dark border border-surface-border px-2 py-2 text-sm";
const order: Kind[] = ["region", "room", "evidence", "event", "npc", "objective", "ending"];
const wrap = "space-y-4 text-sm text-slate-300 break-words [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-gold [&_:focus-visible]:outline-offset-2";
const action = "inline-flex items-center gap-1 rounded px-1 py-1 text-gold hover:underline";
const views = [
  { id: "map", label: "地圖", Icon: MapIcon, help: "點房間看裡面有什麼。再點角色或證物，看它有什麼用。" },
  { id: "end", label: "結局", Icon: Flag, help: "看玩家要怎麼走到每個結局。照遊戲規則找出來，不用 AI。" },
  { id: "list", label: "清單", Icon: List, help: "找到任何一個項目，看它怎麼開啟、在哪裡、會影響什麼。" },
  { id: "run", label: "試跑", Icon: Play, help: "照玩家的順序點點看，看遊戲會怎麼判定。不用 AI，也不會存進任何房間。" },
] as const;

export function StoryRelations({ active, onEdit, onReturn, nodes, containers, edges, travel_mode, npc_placements,
  npc_encounters, npcs, objectives, endings, roundLimit }: Props) {
  const data = useMemo(() => {
    if (!active) return null;
    const index = buildStoryRelations({ nodes, containers, edges, travel_mode, npc_placements,
      npc_encounters, npcs, objectives, endings, roundLimit });
    return { ...index, checks: checkStory(index) };
  }, [active, nodes, containers, edges, travel_mode, npc_placements, npc_encounters, npcs, objectives, endings, roundLimit]);
  const [view, setView] = useState<(typeof views)[number]["id"]>("map");
  const [spot, setSpot] = useState<{ item: Entity }>();
  const mapMemory = useRef(emptyMemory);
  const [ending, setEnding] = useState("");
  const [run, setRun] = useState<Action[]>([]);
  // Offer the way back only after an edit link was used here.
  const [away, setAway] = useState(false);
  useEffect(() => { if (active) setAway(false); }, [active]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [selection, setSelection] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [showDetail, setShowDetail] = useState(false);
  const list = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLHeadingElement>(null);
  // Events have no id. Follow the draft row, or the position while no row was added or removed.
  const followed = useRef<{ key: string; row?: unknown; count: number }>();
  const last = followed.current;
  let current: Entity | undefined;
  if (data) {
    const moved = last?.row && last.key === selection ? data.items.find(x => x.row === last.row) : undefined;
    const lost = last?.row && last.key === selection && !moved && last.count !== data.events.length;
    current = moved ?? (lost ? undefined : data.items.find(x => x.key === selection)) ?? data.start ?? data.items[0];
  }
  useEffect(() => {
    if (!data || !current) return;
    followed.current = { key: current.key, row: current.row, count: data.events.length };
    if (selection && selection !== current.key) setSelection(current.key);
  }, [data, current, selection]);
  if (!data) return away ? <button type="button" onClick={onReturn}
    className="fixed bottom-5 left-1/2 z-40 inline-flex min-h-[44px] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-gold bg-surface-card px-5 text-sm text-gold shadow-xl hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold">
    <ArrowLeft size={16} />回到故事總覽</button> : null;
  const { items, start, checks, unused } = data;
  function leave(tab: "world" | "gm", place?: string) {
    setAway(true);
    onEdit(tab, place);
  }
  function addRoom() {
    leave("gm");
    requestAnimationFrame(() => document.getElementById("story-map")?.scrollIntoView({ block: "start" }));
  }
  const problems = checks.filter(c => c.level === "problem");
  const hints = checks.filter(c => c.level === "hint");
  const viewBar = <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
    <div role="group" aria-label="檢視方式" className="flex rounded-lg border border-surface-border bg-surface-card p-1">
      {views.map(({ id, label, Icon }) => <button type="button" key={id} aria-pressed={view === id}
        onClick={() => { if (id === "map" && current) setSpot({ item: current }); setView(id); }}
        className={"inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-md px-4 " + (view === id ? "bg-gold-dim text-gold" : "text-slate-300 hover:text-white")}>
        <Icon size={15} className="hidden sm:block" />{label}</button>)}
    </div>
    <p className="min-w-0 flex-1 basis-64 text-slate-400">{views.find(v => v.id === view)!.help}</p>
  </div>;
  if (!current) return <div className={wrap}>{viewBar}
    {view === "end" ? <StoryEndings index={data} checks={checks} picked="" onPick={() => {}} onEdit={addRoom} onTry={() => {}} />
      : view === "run" ? <StoryTestRun index={data} actions={run} onActions={setRun} onAddRoom={addRoom} />
      : <StoryMap index={data} checks={checks} onSelect={() => {}} onEdit={addRoom} memory={mapMemory} />}</div>;

  const shown = current;
  // Skip entries deleted since they were visited.
  const past = history.filter(key => key !== shown.key && items.some(x => x.key === key));
  function jump(item: Entity, back = false) {
    if (back) setHistory(past.slice(0, -1));
    else if (item !== shown) setHistory([...past, shown.key]);
    setSelection(item.key);
    setShowDetail(true);
    requestAnimationFrame(() => {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "nearest" });
    });
  }
  /** Show a checked item where the creator is looking. The map has no goals. */
  function show(item: Entity) {
    if (view === "map" && ["room", "evidence", "npc", "event"].includes(item.kind)) {
      setSelection(item.key);
      setSpot({ item });
      return;
    }
    if (item.kind === "ending") {
      setSelection(item.key);
      setEnding(item.key);
      setView("end");
      return;
    }
    setView("list");
    jump(item);
  }
  function editEnding(item?: Entity) {
    if (item) return edit(item);
    if (!data?.graph) return addRoom();
    leave("gm");
    requestAnimationFrame(() => document.getElementById("story-endings")?.scrollIntoView({ block: "start" }));
  }
  function edit(item: Entity = shown) {
    const owner = item.kind === "evidence" ? item.inside[0].target ?? item : item;
    const row = items.filter(x => x.kind === owner.kind).indexOf(owner);
    leave(owner.kind === "objective" ? "world" : "gm", owner.kind === "room" || owner.kind === "region" ? owner.id : undefined);
    requestAnimationFrame(() => {
      const target = document.getElementById(`story-${owner.kind}-${row}`) ?? document.getElementById("story-map");
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "start" });
    });
  }
  function name(item: Entity) {
    return <button type="button" key={item.key} className={action + " text-left"} onClick={() => view === "list" ? jump(item) : show(item)}>{item.name}</button>;
  }
  function links(rows: Link[]) {
    return rows.map(({ target, label }, i) => <div key={i}>{label} {target && name(target)}</div>);
  }
  const groups = new Map<string, Entity[]>();
  for (const x of order.flatMap(k => items.filter(item => item.kind === k))) {
    if ((filter && filter !== x.kind) || !x.name.toLowerCase().includes(query.trim().toLowerCase())) continue;
    const group = x.kind === "region" ? x.name : x.region?.name ??
      (x.kind === "npc" && !x.inside.some(l => l.target) ? "沒有固定地點的角色" : kinds[x.kind]);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(x);
  }
  function summary(x: Entity) {
    const parts = [kinds[x.kind]];
    if (x === start) parts.push("起點");
    if (x.kind === "room") for (const k of ["evidence", "npc", "event"] as const) {
      const count = new Set(x.inside.filter(l => l.target?.kind === k).map(l => l.target)).size;
      if (count) parts.push(kinds[k] + " " + count);
    }
    else if (x.kind !== "region") {
      const places = Array.from(new Set(x.inside.flatMap(l => l.target ? [l.target.name] : [])));
      if (places.length) parts.push("在" + places.join("、"));
    }
    return parts.join(" · ");
  }
  const related = checks.filter(c => c.target === current ||
    (c.level === "hint" && c.target === unused[0] && unused.includes(current)));
  const container = current.kind === "region" || current.kind === "room";
  const heading = container ? "怎麼開啟" : current.kind === "evidence" ? "怎麼取得" : current.kind === "npc" ? "何時出現" :
    current.kind === "event" ? "怎麼發生" : "怎麼達成";
  return (
    <div className={wrap}>
      {viewBar}
      {!!problems.length && <section className="rounded-xl border border-rose-400/40 bg-surface-card p-3">
        <h2 className="flex items-center gap-2 font-medium text-rose-300"><AlertTriangle size={16} />有 {problems.length} 個問題要修</h2>
        <div className="mt-1 max-h-48 overflow-y-auto">{problems.map((c, i) => <button type="button" key={i} onClick={() => show(c.target)}
          className="block w-full py-1.5 text-left leading-6 text-slate-200 hover:underline"><span className="sr-only">問題 </span>{c.text}</button>)}</div>
      </section>}
      {!checks.length ? <p className="flex items-center gap-2"><ClipboardCheck size={16} className="text-gold" />沒有發現問題</p> : !!hints.length &&
        <details className="px-1">
          <summary className="cursor-pointer py-1">{problems.length ? "另外有 " : "沒有發現問題，有 "}{hints.length} 個提醒</summary>
          <div className="max-h-60 overflow-y-auto p-1">{hints.map((c, i) => (
            <div key={i}>
              <button type="button" className="py-1.5 text-left leading-6 hover:underline" onClick={() => show(c.target)}><span className="text-gold">提醒</span> {c.text}</button>
              {c.target === unused[0] && unused.map(name)}
            </div>
          ))}</div>
        </details>}
      {view === "map" && <StoryMap index={data} checks={checks} focus={spot} memory={mapMemory} onSelect={item => setSelection(item.key)}
        onEdit={item => item ? edit(item) : addRoom()} />}
      {view === "end" && <StoryEndings index={data} checks={checks} picked={ending} onPick={setEnding} onEdit={editEnding}
        onTry={actions => { setRun(actions); setView("run"); }} />}
      {view === "run" && <StoryTestRun index={data} actions={run} onActions={setRun} onAddRoom={addRoom} />}
      {view === "list" && <div className="grid gap-3 sm:grid-cols-[36%_1fr] items-start">
        <aside className={panel + (showDetail ? " hidden sm:block" : "")}>
          <label className="relative block">
            <Search size={14} className="absolute left-2 top-3" />
            <input ref={list} type="search" aria-label="搜尋名稱" placeholder="搜尋名稱" className={control + " w-full pl-7"}
              value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <select aria-label="篩選類別" className={control + " mt-2 w-full"} value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">全部類別</option>
            {(Object.keys(kinds) as Kind[]).map(k => <option key={k} value={k}>{kinds[k]}</option>)}
          </select>
          <div className="sm:max-h-[65vh] sm:overflow-y-auto p-1">
            {!groups.size && <p className="mt-3">找不到符合的項目。</p>}
            {Array.from(groups, ([title, rows]) => (
              <div key={title}>
                <h3 className="mt-4 mb-1 text-xs text-slate-400">{title} · {rows.length}</h3>
                {rows.map(x => (
                  <button type="button" key={x.key} aria-current={x === current} onClick={() => jump(x)}
                    className={"block w-full rounded-md p-2 text-left hover:bg-surface-hover " + (x === current ? "bg-gold-dim text-gold" : "")}>
                    {x.name}
                    <span className="block text-xs text-slate-400">{summary(x)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </aside>
        <article className={panel + " space-y-3 leading-relaxed " + (showDetail ? "" : "hidden sm:block")}>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={action + " sm:hidden"} onClick={() => {
              setShowDetail(false);
              requestAnimationFrame(() => list.current?.focus());
            }}><ArrowLeft size={14} />返回清單</button>
            <button type="button" disabled={!past.length} className={action + " disabled:opacity-40"}
              onClick={() => jump(items.find(x => x.key === past[past.length - 1]) ?? shown, true)}>上一個</button>
            <button type="button" className={action + " ml-auto"} onClick={() => edit()}><Pencil size={14} />前往編輯</button>
          </div>
          <h2 ref={detail} tabIndex={-1} className="text-lg text-white scroll-mt-24">{current.name}</h2>
          <section>
            <h3 className="font-medium text-gold">{heading}</h3>
            {links(current.incoming)}
            {current.kind === "event" && typeof (current.row as { beat?: unknown })?.beat === "string" && !!(current.row as { beat: string }).beat.trim() &&
              <p>內容：{(current.row as { beat: string }).beat}</p>}
            {!current.rules.length && !current.incoming.length && (current.kind === "objective" ? "由 AI 看劇情判斷" : "尚未設定")}
            {current.rules.filter(rule => rule.place).length > 1 && <p>同時符合多個地點時，以最後一個為準。</p>}
            {current.rules.filter(rule => !current.open || rule.groups.length).map((rule, i) => (
              <div key={i} className="mt-2 rounded-lg bg-surface-dark p-2">
                {rule.label} {rule.place && name(rule.place)}
                {!rule.groups.length && current.kind !== "objective" && <p>{current.kind === "npc" ? "不限條件" : current.kind === "room" ? "沒有設定條件，因此無法進入" : "未設定條件"}</p>}
                {rule.groups.map((group, j) => (
                  <div key={j}>
                    {j > 0 && <div className="my-1 border-t border-surface-border text-gold">或</div>}
                    {group.map((t, k) => (
                      <div key={k}>
                        {k > 0 && <span className="text-gold">且 </span>}
                        {t.label} {t.targets.map(name)}
                        {!t.targets.length && ["visit","after","item","count","objective","npc_alive","npc_dead"].includes(t.kind) && "（找不到對應項目）"}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </section>
          <section>
            <h3 className="font-medium text-gold">{container ? "這裡有什麼" : "在哪裡"}</h3>
            {current.inside.length ? links(current.inside) : container ? "尚未放入項目" : "沒有指定地點"}
          </section>
          <section>
            <h3 className="font-medium text-gold">會影響什麼</h3>
            {current.outgoing.length ? current.outgoing.map((l, i) => {
              // One thing is often only part of what a rule asks for.
              const rules = l.target?.rules.filter(r => r.label === l.label && r.groups.some(g => g.some(t => t.targets.includes(shown)))) ?? [];
              return <div key={i}>{links([l])}{rules.map((r, j) => <p key={j} className="mb-2 text-slate-400">條件：{ruleText(r)}</p>)}</div>;
            }) : "不會影響其他規則"}
          </section>
          {!!related.length && <section><h3 className="font-medium text-gold">相關問題與提醒</h3>
            {related.map((c, i) => <p key={i}>{c.text}</p>)}</section>}
        </article>
      </div>}
    </div>
  );
}
