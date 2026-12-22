"use client";

import React, { type MutableRefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Clock3, MapPin, Package, Pencil, Plus, UserRound, X, Zap } from "lucide-react";
import { type Entity, type StoryIndex } from "@/lib/game/story-relations";
import type { StoryCheck } from "@/lib/game/story-checks";
import { ruleText as condition, ruleTime, timeline, type Rule } from "@/lib/game/story-round";

const gold = "#c9a96e";
const loose = "unplaced";
const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";
const control = focus + " inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-2 rounded-lg px-3 hover:bg-surface-hover hover:text-gold";
const wide = 216, height = 96;

function Timing({ rule, round, start }: { rule: Rule; round: number; start?: Entity }) {
  const { badge, justReady } = ruleTime(rule, round, start);
  return badge ? <span className={"mt-1 block rounded px-1 py-0.5 text-xs " +
    (justReady ? "bg-gold text-surface-dark" : "bg-surface-dark text-slate-300")}>{badge}</span> : null;
}

function effects(owner: Entity, source?: Entity) {
  const reasons = new Set<string>();
  const rules = owner.rules.filter(rule => {
    let matched = false;
    for (const group of rule.groups) for (const term of group) {
      if (!source || !term.targets.includes(source)) continue;
      matched = true;
      const place = !rule.place ? "" : owner.kind === "objective" ? "（要在「" + rule.place.name + "」）" : "於" + rule.place.name;
      reasons.add(rule.label + place + (term.kind === "count" ? "（其中一件）" : ""));
    }
    return matched;
  });
  for (const link of source?.outgoing ?? []) {
    if (link.target !== owner || link.label === "路徑通往" || rules.some(r => r.label === link.label)) continue;
    reasons.add(link.label);
    if (source?.kind === "event") rules.push(...source.rules);
    else if (owner.kind === "objective") rules.push(...owner.rules.filter(r => r.groups.length));
  }
  return { owner, rules, reasons: Array.from(reasons), hit: reasons.size > 0 };
}

type Point = { x: number; y: number };

// Walk both directions for proximity only. Travel directions come solely from adj.
const sentence = (rule: Rule, empty: string) => rule.groups.length ? condition(rule) : empty;
/** How the player gets to this thing, in plain words. */
function origin(item: Entity, start?: Entity): { title: string; lines: string[] } {
  const beat = (item.row as { beat?: unknown } | undefined)?.beat;
  switch (item.kind) {
    case "room": return { title: "怎麼進來", lines: [item === start ? "玩家從這裡開始" : item.open ? "開場就能進入" : sentence(item.rules[0], "沒有設定解鎖條件，所以進不去")] };
    case "evidence": return { title: "怎麼取得", lines: item.inside.map(l => l.target ? "在「" + l.target.name + "」找到" : l.label) };
    case "event": return { title: "怎麼發生", lines: [sentence(item.rules[0], "沒有設定條件，所以不會發生"),
      ...item.incoming.filter(l => !l.target).map(l => l.label), ...item.inside.map(l => l.target ? "玩家要在「" + l.target.name + "」" : l.label),
      ...(typeof beat === "string" && beat.trim() ? ["內容：" + beat.trim()] : [])] };
    default: {
      const lines = [...item.rules.filter(r => r.place).map(r => "在「" + r.place!.name + "」" + (r.groups.length ? "：" + condition(r) : "")),
        ...item.incoming.filter(l => l.target?.kind === "event").map(l => "由「" + l.target!.name + "」帶來")];
      return { title: "在哪裡出現", lines: lines.length ? lines : ["沒有固定地點，跟著劇情出現"] };
    }
  }
}

function layout(index: StoryIndex, width: number, expanded?: Entity) {
  const { rooms, draft, adj, playable, graph, start } = index;
  const edges = draft.travel_mode === "edges";
  // Lines need room between cards. A free-travel grid can sit closer together.
  const step = edges ? 248 : 200, gap = edges ? 128 : 108;
  const columns = Math.max(1, 1 + Math.floor((width - wide - 40) / step));
  const neighbours = rooms.map(() => new Set<number>());
  const paths: { a: number; b: number; both: boolean; auto: boolean }[] = [];
  const numberOf = (id: string) => rooms.indexOf(playable.find(r => r.id === id)!);
  adj.forEach((tos, from) => tos.forEach(to => {
    const a = numberOf(from), b = numberOf(to);
    const both = !!adj.get(to)?.has(from);
    if (a < 0 || b < 0 || (both && a > b)) return;
    neighbours[a].add(b);
    neighbours[b].add(a);
    const region = rooms[a].region;
    const auto = !!region && region === rooms[b].region &&
      !!graph?.containers.some(c => c.id === region.id && c.all_children_connected);
    paths.push({ a, b, both, auto });
  }));
  const saved = rooms.map((room, i) => {
    const pos = draft.nodes?.[i].pos;
    if (!edges || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    const parent = room.region && draft.containers?.find(c => c.id === room.region?.id)?.pos;
    return { x: pos.x + (parent?.x || 0), y: pos.y + (parent?.y || 0) };
  });
  const minX = Math.min(...saved.map(p => p?.x ?? Infinity));
  const minY = Math.min(...saved.map(p => p?.y ?? Infinity));
  const points: Point[] = [];
  const grid = (list: number[], base: number) => list.forEach((i, j) =>
    points[i] = { x: j % columns * step, y: base + Math.floor(j / columns) * gap });
  const drawn = saved.some(Boolean);
  if (drawn) {
    // The creator's own arrangement. Cards are larger here, so push collisions down.
    saved.forEach((p, i) => {
      if (!p) return;
      const x = Math.min(12000, (p.x - minX) * step / 178);
      let y = Math.min(12000, (p.y - minY) * gap / 96);
      while (points.some(q => q && Math.abs(q.x - x) < wide + 16 && Math.abs(q.y - y) < height + 20)) y += gap;
      points[i] = { x, y };
    });
    grid(rooms.map((_, i) => i).filter(i => !saved[i]), Math.max(...points.map(p => p?.y ?? 0)) + gap);
  } else {
    // One column per step away from the start, so paths only join neighbouring columns.
    const seen = new Set<number>(), alone: number[] = [];
    let base = 0;
    const first = start ? rooms.indexOf(start) : 0;
    for (const seed of [first, ...rooms.map((_, i) => i)]) {
      if (seen.has(seed) || !rooms[seed]) continue;
      seen.add(seed);
      if (!neighbours[seed].size) { alone.push(seed); continue; }
      const levels = [[seed]];
      for (let level = levels[0]; level.length; levels.push(level)) {
        const next: number[] = [];
        level.forEach(i => neighbours[i].forEach(k => { if (!seen.has(k)) { seen.add(k); next.push(k); } }));
        level = next;
      }
      const tallest = Math.max(...levels.map(l => l.length));
      levels.forEach((level, depth) => level.forEach((i, j) =>
        points[i] = { x: depth * step, y: base + (j + (tallest - level.length) / 2) * gap }));
      base += tallest * gap;
    }
    grid(alone.sort((a, b) => a - b), base);
  }
  const selected = expanded && points[rooms.indexOf(expanded)];
  // An empty room opens to a short note, so it needs little space.
  const panelSpace = expanded?.inside.some(l => l.target && l.target.kind !== "region") ? 344 : 120;
  const span = Math.max(0, ...points.map(p => p.x + wide));
  const left = Math.max(20, (width - span) / 2);
  const top = points.length && !expanded ? Math.max(32, (324 - Math.max(...points.map(p => p.y + height))) / 2) : 32;
  const pushed = (p: Point) => !!selected && p.y > selected.y && (drawn || Math.abs(p.x - selected.x) < 190);
  // Make room for the open panel. Other columns stay where they were.
  const cards = points.map((p, i) => {
    const small = !!expanded && expanded !== rooms[i];
    return { x: p.x + left + wide / 2, y: p.y + top + height / 2 + (pushed(p) ? panelSpace : 0),
      w: small ? 152 : expanded ? wide : 176, h: small ? 76 : expanded ? height : 84 };
  });
  return { paths, cards, width: span + 2 * left,
    height: Math.max(324, ...cards.map((c,i) => c.y + 80 + (expanded === rooms[i] ? panelSpace : 0))) };
}

/** Where a line from `from` to the middle of a card meets its border. */
function edge(card: Point & { w: number; h: number }, from: Point) {
  const dx = from.x - card.x, dy = from.y - card.y;
  const scale = 1 / Math.max(Math.abs(dx) / (card.w / 2 + 2), Math.abs(dy) / (card.h / 2 + 2), 0.01);
  return { x: card.x + dx * scale, y: card.y + dy * scale };
}

function Paths({ plan, marker }: { plan: ReturnType<typeof layout>; marker: string }) {
  return <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full">
    <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path d="M0 0L7 4L0 8" fill="#94a3b8" />
    </marker></defs>
    {plan.paths.map(({ a, b, auto, both }, number) => {
      const p = plan.cards[a], q = plan.cards[b];
      const side = Math.sign(q.x - p.x) * Number(Math.abs(p.x - q.x) > (p.w + q.w) / 2 + 8);
      const from = { x: p.x + side * p.w / 2, y: p.y };
      let to = side ? { x: q.x - side * (q.w / 2 + 2), y: q.y } : edge(q, p);
      // A straight line behind another room would look like a path to that room.
      const near = Math.abs(q.x - p.x) < 260;
      const blocked = !(side && near) && plan.cards.some((c, i) => i !== a && i !== b && Array.from({ length: 23 }, (_, k) => (k + 1) / 24)
        .some(t => Math.abs(from.x + (to.x - from.x) * t - c.x) < c.w / 2 + 4 && Math.abs(from.y + (to.y - from.y) * t - c.y) < c.h / 2 + 4));
      // Slant only in the clear strip between columns, never beside a wider open card.
      const stub = side && Math.abs(q.x - p.x) > wide + 16 ? wide / 2 + 4 : 0;
      let d = `M${from.x} ${from.y} ` + (stub ? `H${p.x + side * stub} L${q.x - side * stub} ${q.y} H${to.x}` : `L${to.x} ${to.y}`);
      if (blocked) {
        const dx = q.x - p.x, dy = q.y - p.y, length = Math.hypot(dx, dy) || 1;
        const nx = dy / length, ny = -dx / length;
        const lift = 2 * (Math.abs(nx) * wide / 2 + Math.abs(ny) * height / 2 + 14);
        const curve = (force: number) => {
          const m = { x: (p.x + q.x) / 2 + nx * lift * force, y: (p.y + q.y) / 2 + ny * lift * force };
          to = edge(q, m);
          return { d: `M${p.x} ${p.y} Q${m.x} ${m.y} ${to.x} ${to.y}`, points: Array.from({ length: 41 }, (_, k) => {
            const t = k / 40, u = 1 - t;
            return { x: u*u*p.x + 2*u*t*m.x + t*t*q.x, y: u*u*p.y + 2*u*t*m.y + t*t*q.y };
          }) };
        };
        // Or walk the empty strips between rows and columns.
        // Each line keeps its own lane, so two paths never merge into one.
        const lane = (number % 5 - 2) * 9;
        const walk = (...all: Point[]) => {
          return { d: "M" + all.map(c => c.x + " " + c.y).join(" L"), points: all.slice(1).flatMap((c, i) =>
            Array.from({ length: 31 }, (_, k) => ({ x: all[i].x + (c.x - all[i].x) * k / 30, y: all[i].y + (c.y - all[i].y) * k / 30 }))) };
        };
        const row = (at: number) => { const y = at + lane;
          return walk({ x: p.x + lane, y: p.y }, { x: p.x + lane, y }, { x: q.x + lane, y },
            { x: q.x + lane, y: q.y + (Math.sign(y - q.y) || 1) * (q.h / 2 + 2) }); };
        const column = (at: number) => { const x = at + lane;
          return walk({ x: p.x, y: p.y + lane }, { x, y: p.y + lane }, { x, y: q.y + lane },
            { x: q.x + (Math.sign(x - q.x) || 1) * (q.w / 2 + 2), y: q.y + lane }); };
        const down = Math.sign(dy) || 1, right = Math.sign(dx) || 1;
        const routes = [curve(1), curve(-1), row((p.y + q.y) / 2), column((p.x + q.x) / 2),
          row(p.y + down * 64), row(q.y - down * 64), column(p.x + right * 124), column(q.x - right * 124), curve(1.6), curve(-1.6)]
          .filter(r => r.points.every(c => c.x > 2 && c.y > 2));
        const crossed = (r: { points: Point[] }) => plan.cards.filter((c, i) => i !== a && i !== b && r.points
          .some(t => Math.abs(t.x - c.x) < c.w / 2 + 4 && Math.abs(t.y - c.y) < c.h / 2 + 4)).length;
        const best = routes.map(r => ({ r, n: crossed(r) })).sort((x, y) => x.n - y.n)[0];
        if (best) d = best.r.d;
      }
      return <path key={a + "-" + b} d={d} fill="none"
        stroke="#94a3b8" strokeWidth="1.25" strokeDasharray={auto ? "5 5" : undefined}
        markerEnd={both ? undefined : "url(#" + marker + ")"} />;
    })}
  </svg>;
}

/** Stops along the story's rounds. Nothing on this map changes between two stops. */
function RoundBar({ index, round, change }: { index: StoryIndex; round: number; change: (n: number) => void }) {
  const { max, ticks } = timeline(index);
  if (!ticks.length) return null;
  const limit = index.draft.roundLimit;
  const ready = index.items.flatMap(owner => owner.rules.filter(rule => round && ruleTime(rule, round, index.start).justReady)
    .map(rule => ({ owner, rule })));
  return <div className="border-t border-surface-border bg-surface-card px-5 py-4">
    <p className="flex flex-wrap items-center gap-2 text-sm text-slate-200"><Clock3 size={16} className="text-gold" />到了第幾回合，會有什麼不同？
      {!!limit && limit > 0 && <span className="ml-auto text-[13px] text-slate-400">故事共 {max} 回合</span>}</p>
    <div role="group" aria-label="預覽回合" className="mt-3 flex flex-wrap items-center gap-y-2">
      {[0, ...ticks].map((n, i) => <React.Fragment key={n}>
        {i > 0 && <span aria-hidden className="h-px w-4 bg-gold-dim sm:w-7" />}
        <button type="button" onClick={() => change(n)} aria-pressed={round === n} aria-label={n ? "第 " + n + " 回合" : "開場"}
          className={control + " border tabular-nums " + (round === n ? "border-gold bg-gold-dim text-gold" : "border-surface-border bg-surface-dark")}>{n || "開場"}</button>
      </React.Fragment>)}
    </div>
    <div aria-live="polite" className="mt-3 space-y-2 text-sm empty:hidden">
      {!!round && !ready.length && <p className="text-slate-400">第 {round} 回合沒有新的變化</p>}
      {ready.map(({ owner, rule }, i) => <p key={i} className="leading-6 text-slate-200">
        <span className="text-gold">{rule.label}：{owner.name}</span>{rule.place && "（在「" + rule.place.name + "」）"}
        <span className="block text-slate-300">{condition(rule)}{owner.kind === "event" && owner.incoming.filter(l => !l.target).map(l => "，" + l.label)}</span>
        {owner.kind === "event" && typeof (owner.row as { beat?: unknown })?.beat === "string" && <span className="block text-slate-400 empty:hidden">{(owner.row as { beat: string }).beat}</span>}
      </p>)}
    </div>
  </div>;
}

type Props = {
  index: StoryIndex;
  checks: StoryCheck[];
  /** Item to show. A new object shows it again, even when the item is the same. */
  focus?: { item: Entity };
  onSelect: (item: Entity) => void;
  onEdit: (item?: Entity) => void;
  /** What was open, kept by the page so it survives a trip to the edit form. */
  memory: MutableRefObject<MapMemory>;
};
export type MapMemory = { open: string; near: string; pick: string; target: string; preview: number; asked?: { item: Entity } };
export const emptyMemory: MapMemory = { open: "", near: "", pick: "", target: "", preview: 0 };

export function StoryMap({ index, checks, focus: asked, onSelect, onEdit, memory }: Props) {
  const { nodes, travel_mode } = index.draft;
  const [open, setOpen] = useState(memory.current.open);
  const [near, setNear] = useState(memory.current.near);
  const [pick, setPick] = useState(memory.current.pick);
  const [target, setTarget] = useState(memory.current.target);
  const [preview, setPreview] = useState(memory.current.preview);
  const round = timeline(index).ticks.includes(preview) ? preview : 0;
  const [width, setWidth] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const roomButton = useRef<HTMLButtonElement>(null);
  const unplacedButton = useRef<HTMLButtonElement>(null);
  const tileButton = useRef<HTMLButtonElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const arrow = useRef<SVGPathElement>(null);
  const marker = "travel" + useId().replace(/:/g, "");
  const mobile = width < 760;
  const { rooms, actors, events, goals, finales, start } = index;
  const unplaced = [...actors, ...events].filter(e => !e.inside.some(l => l.target?.kind === "room"));
  const room = rooms.find(r => r.key === open);
  const nearRoom = room ?? rooms.find(r => r.key === near) ?? start;
  const floating = open === loose && !!unplaced.length;
  const showing = floating || !!room;
  const contents = floating ? unplaced : room?.inside.flatMap(l => l.target && ["npc","event","evidence"].includes(l.target.kind) ? [l.target] : []) ?? [];
  const tile = contents.find(e => e.key === pick);
  const source = tile ?? room;
  const groups = [goals, rooms, actors, events, finales].filter(g => g.length).map(group =>
    group.map(e => effects(e, source)).filter(row => row.hit)).filter(g => g.length);
  const matches = groups.flat();
  const how = source && origin(source, start);
  const active = matches.find(m => m.owner.key === target) ?? matches[0];
  const plan = layout(index, width, !mobile ? room : undefined);

  const troubled = useMemo(() => {
    const seen = new Set<Entity>();
    for (const c of checks) if (c.level === "problem") {
      seen.add(c.target);
      if (c.target.kind !== "room") c.target.inside.forEach(l => l.target && seen.add(l.target));
    }
    return seen;
  }, [checks]);

  useEffect(() => {
    const item = asked?.item;
    if (!item || memory.current.asked === asked) return;
    const at = item.kind === "room" ? item : item.inside.find(l => l.target?.kind === "room")?.target;
    if (at) setNear(at.key);
    setOpen(at ? at.key : ["npc", "event"].includes(item.kind) ? loose : "");
    setPick(item === at ? "" : item.key);
    setTarget("");
  }, [asked]);

  useEffect(() => { memory.current = { open, near, pick, target, preview, asked }; });

  function select(item: Entity) {
    const same = item.key === pick;
    setPick(same ? "" : item.key);
    setTarget("");
    if (!same) onSelect(item);
    else if (room) onSelect(room);
  }
  function toggle(key: string) {
    if (open === key) (floating ? unplacedButton : roomButton).current?.focus({ preventScroll: true });
    const picked = rooms.find(r => r.key === key);
    if (picked) setNear(key);
    if (picked && open !== key) onSelect(picked);
    setOpen(open === key ? "" : key);
    setPick("");
    setTarget("");
  }
  useEffect(() => {
    if (!showing) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") toggle(open); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [showing, open]);

  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    // Overview: stay near the room just closed, or begin at the start room.
    const box = map.current, button = box?.querySelector<HTMLElement>("[data-near]");
    if (box && button) {
      box.scrollLeft = button.offsetLeft + button.offsetWidth/2 - box.clientWidth/2;
      box.scrollTop = room ? button.offsetTop - 24 : button.offsetTop + button.offsetHeight/2 - box.clientHeight/2;
    }
    if (panel.current) panel.current.scrollTop = 0;
  }, [open, width]);
  useLayoutEffect(() => {
    const container = panel.current, button = tileButton.current;
    if (!container || !button || mobile) return;
    const delta = button.getBoundingClientRect().top - container.getBoundingClientRect().top;
    if (delta < 6 || delta + button.offsetHeight > container.clientHeight - 6)
      container.scrollTop += delta - Math.max(6, (container.clientHeight - button.offsetHeight)/2);
  }, [pick, width, round]);
  useLayoutEffect(() => {
    const box = list.current, button = activeButton.current;
    if (!box) return;
    if (!button) { box.scrollTop = 0; return; }
    const delta = button.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (delta < 4 || delta + button.offsetHeight > box.clientHeight - 4)
      box.scrollTop += delta - 30;
  }, [open, pick, active?.owner.key, width, round]);

  // Measure in one coordinate system. Hide the connector if either end is clipped.
  useLayoutEffect(() => {
    const path = arrow.current, a = tileButton.current, b = activeButton.current;
    if (!path || !a || !b) return;
    function draw() {
      const origin = path!.ownerSVGElement!.getBoundingClientRect();
      const left = a!.getBoundingClientRect(), right = b!.getBoundingClientRect();
      // A left-hand tile leaves from below, so the line never crosses its neighbour's name.
      const box = panel.current!.getBoundingClientRect();
      const under = box.right - left.right > 40;
      const x = under ? left.left + left.width/2 : left.right;
      const y = under ? left.bottom + 7 : left.top + Math.min(left.height/2, 150);
      const end = right.left - 2, bottom = right.top + Math.min(28, right.height/2);
      const visible = (el: HTMLElement | null, px: number, py: number) => {
        if (!el) return true;
        const r = el.getBoundingClientRect();
        return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
      };
      if (!visible(panel.current,x,y) || (!floating && !visible(map.current,x,y)) || !visible(list.current,end,bottom)) {
        path!.removeAttribute("d");
        return;
      }
      const sx = x-origin.left, sy = y-origin.top, tx = end-origin.left, ty = bottom-origin.top;
      const out = under ? box.right - origin.left : sx;
      path!.setAttribute("d", `M${sx} ${under ? sy-3 : sy} V${sy} H${out} C${out+40} ${sy} ${tx-50} ${ty} ${tx} ${ty} m-7 -4 l7 4 -7 4`);
    }
    draw();
    const observer = new ResizeObserver(draw);
    for (const el of [a,b,root.current!,list.current!,panel.current!]) observer.observe(el);
    window.addEventListener("scroll", draw, true);
    window.addEventListener("resize", draw);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", draw, true);
      window.removeEventListener("resize", draw);
    };
  });

  function renderTile(e: Entity) {
    const item = e.kind === "evidence", event = e.kind === "event";
    const Icon = item ? Package : event ? Zap : UserRound;
    const chosen = tile === e;
    const rules = e.rules.filter(r => event || (r.label === "角色出現" && r.place === room));
    const how = item && nodes?.[rooms.indexOf(room!)]?.evidence?.[contents.filter(t => t.kind === "evidence").indexOf(e)]?.how;
    return <button type="button" key={e.key} ref={chosen ? tileButton : undefined} aria-pressed={chosen}
      onClick={() => select(e)} className={focus + " flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-sm " +
      (chosen ? "border-gold bg-gold-dim text-gold-light ring-2 ring-gold ring-offset-2 ring-offset-surface " :
        "border-white/10 bg-surface-hover text-slate-100 hover:border-gold ") + (item ? "min-h-[48px]" : "min-h-[92px]")}>
      <span className="flex items-center gap-1 text-xs text-gold"><Icon size={14} />{event && "事件"}
        {troubled.has(e) && <span className="text-rose-300">要檢查</span>}</span>
      {e.name}
      {event && <span className="text-xs text-slate-300">{e.inside[0]?.target?.name ?? e.inside[0]?.label}</span>}
      {rules.map((r,i) => <span key={i} className="text-[13px] leading-5 text-slate-300">{condition(r)}
        {!!round && <Timing rule={r} round={round} start={start} />}</span>)}
      {e.incoming.filter(l => !l.target).map((l,i) => <span key={i} className="text-xs">{l.label}</span>)}
      {chosen && how && <span className="text-xs text-slate-200">{how}</span>}
    </button>;
  }
  const people = contents.filter(e => e.kind !== "evidence");
  const items = contents.filter(e => e.kind === "evidence");
  const tiles = <div ref={panel} className={"rounded-2xl border border-gold-dim bg-surface-card p-3 shadow-xl " +
    (mobile ? "" : "max-h-[328px] overflow-auto")}>
    {(mobile || floating) && <div className="mb-3 text-center font-semibold text-gold">{room?.name ?? "其他角色與事件"}</div>}
    {!!people.length && <div className="grid grid-cols-2 gap-3">{people.map(renderTile)}</div>}
    {!!people.length && !!items.length && <hr className="my-3 border-gold-dim" />}
    {!!items.length && <div className="grid grid-cols-2 gap-3">{items.map(renderTile)}</div>}
    {room?.inside.filter(l => !l.target).map((l,i) => <div key={i} className="text-xs text-slate-300">{l.label}</div>)}
    {!contents.length && <div className="py-3 text-center text-sm text-slate-400">這裡還是空的，按「編輯」加入角色或證物</div>}
  </div>;

  return <div ref={root} className="w-full min-w-0 max-w-full overflow-hidden rounded-2xl border border-surface-border bg-surface-dark text-slate-100 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2 border-b border-surface-border px-4 py-3 text-sm">
      <h2 className="mr-2 flex items-center gap-2 font-serif text-lg font-bold text-gold"><MapPin size={18} />故事地圖</h2>
      {travel_mode !== "edges" && <span className="text-slate-300">自由移動：可前往任何已解鎖的地點</span>}
      <div className="ml-auto flex flex-wrap gap-2">
        {!!unplaced.length && <button type="button" ref={unplacedButton} aria-expanded={floating} onClick={() => toggle(loose)}
          className={control + " border border-surface-border text-slate-200"}>其他角色與事件 · {unplaced.length}</button>}
        {source && <button type="button" className={control + " max-w-full bg-gold-dim text-gold"} onClick={() => onEdit(source)}>
          <Pencil size={14} className="shrink-0" /><span className="truncate">編輯「{source.name}」</span></button>}
        {showing && <button type="button" className={control + " text-gold"} onClick={() => toggle(open)}><X size={16} />關閉</button>}
      </div>
    </div>
    <div className={"relative " + (showing && !mobile ? "grid grid-cols-[minmax(0,1fr)_324px]" : "")}>
      <div className="min-w-0">
        <div ref={map} tabIndex={0} aria-label="地點分布" role="region"
          className={focus + " overflow-auto focus-visible:-outline-offset-2"}
          style={{ maxHeight: mobile ? 304 : floating ? 230 : showing ? 544 : 480,
            backgroundImage: "radial-gradient(#c9a96e18 1px, transparent 1px)", backgroundSize: "22px 22px" }}>
          {!rooms.length ? <div className="py-16 text-center text-slate-300">
            <p>還沒有地點。先放一個玩家開場會在的地方。</p>
            <button type="button" className={control + " mt-3 bg-gold-dim text-gold"} onClick={() => onEdit()}><Plus size={16} />新增地點</button>
          </div> :
          <div className="relative" style={{ width: plan.width, height: plan.height }}>
            <Paths plan={plan} marker={marker} />
            {rooms.map((r,i) => {
              const c = plan.cards[i], chosen = room === r;
              const state = r.open ? "" : nodes?.[i].initial === "discovered" ? "開場鎖著" : "開場隱藏";
              const status = [r === start && "起點", state, !index.playable.includes(r) && "資料未填妥"].filter(Boolean).join(" · ");
              return <button type="button" key={r.key} ref={chosen ? roomButton : undefined}
                data-near={r === nearRoom || undefined} aria-expanded={chosen} onClick={() => toggle(r.key)} title={[r.region?.name, r.name, status].filter(Boolean).join(" · ")}
                style={{ left: c.x-c.w/2, top: c.y-c.h/2, width: c.w, height: c.h }}
                className={focus + " absolute flex flex-col items-center justify-center rounded-2xl border px-2 shadow-lg hover:border-gold " +
                  (chosen ? "border-gold bg-surface-hover text-lg text-gold-light" : showing ?
                    "border-slate-700 bg-surface text-sm text-slate-300 hover:text-white" : "border-white/20 bg-surface-card text-slate-100")}>
                {r.region && <span className="w-full truncate text-xs leading-4 text-slate-400">{r.region.name}</span>}
                <span className="line-clamp-2 max-w-full font-semibold leading-5">{r.name}</span>
                <span className="flex max-w-full items-center gap-2 whitespace-nowrap text-[13px] leading-5 text-slate-200">
                  {([["npc", "角色"], ["evidence", "證物"], ["event", "事件"]] as const).map(([kind, word]) => {
                    const count = r.inside.filter(l => l.target?.kind === kind).length;
                    return !!count && <span key={kind}>{count} {word}</span>;
                  })}
                </span>
                {status && <span className={"text-[13px] leading-5 " + (r === start ? "text-gold" : "text-slate-400")}>{status}</span>}
                {troubled.has(r) && <span className="text-xs text-rose-300">要檢查</span>}
              </button>;
            })}
            {room && !mobile && <div key={room.key} className="absolute" style={{
              width: wide, left: plan.cards[rooms.indexOf(room)].x-wide/2, top: plan.cards[rooms.indexOf(room)].y+height/2+4
            }}>{tiles}</div>}
          </div>}
        </div>
        {showing && (mobile || floating) && <div className="mx-auto max-w-sm p-3">{tiles}</div>}
      </div>
      {showing && <aside className="min-w-0 border border-surface-border bg-surface-card p-4">
        {!source ? <p className="text-sm text-slate-300">點一個角色或事件，看它怎麼出現。</p> : <>
        <h3 className="flex items-center gap-2 font-serif text-lg font-semibold">{mobile && tile && <ArrowDown className="shrink-0 text-gold" size={18} />}{source.name}</h3>
        {how && <div className="mt-2 text-sm leading-6">
          <h4 className="font-medium text-gold">{how.title}</h4>
          {how.lines.map((line, i) => <p key={i} className="text-slate-200">{line}</p>)}
        </div>}
        <h4 aria-live="polite" className="mt-3 text-sm font-medium text-gold">
          {(source.kind === "room" ? "到過這裡" : source.kind === "evidence" ? "取得後" : "它")}{matches.length ? "會影響 " + matches.length + " 項" : "不會影響其他規則"}</h4>
        <div ref={list} tabIndex={matches.length ? 0 : -1} role="region" aria-label="影響清單"
          className={focus + " -mx-2 mt-2 px-2 " + (mobile ? "" : "max-h-[340px] overflow-auto")}>
          {groups.map(group => <section key={group[0].owner.kind}>
            {group.map(row => {
              const { owner, reasons, rules } = row;
              const current = active === row, full = current || matches.length <= 3;
              return <button key={owner.key} type="button" ref={current ? activeButton : undefined}
                aria-pressed={current} onClick={() => setTarget(owner.key)}
                className={focus + " mb-2 block min-h-[40px] w-full rounded-lg border px-3 py-2 text-left text-sm " +
                  (current ? "border-gold bg-gold-dim" : "border-white/15 bg-surface-hover hover:border-gold")}>
                <span className="block text-[13px] text-gold-light">{reasons.join("、")}</span>
                <span className="block font-medium">{owner.name}</span>
                {full && rules.map((r,i) => <span key={i} className="mt-1 block leading-6 text-slate-300">
                  {rules.length > 1 && r.label + "："}{condition(r)}
                  {!!round && <Timing rule={r} round={round} start={start} />}
                </span>)}
                {full && owner.kind === "event" && owner.incoming.filter(l => !l.target).map(l => <span className="block text-slate-300" key={l.label}>{l.label}</span>)}
              </button>;
            })}
          </section>)}
        </div></>}
      </aside>}
      {!mobile && tile && active && <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full">
        <path ref={arrow} stroke={gold} fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
          style={{ filter: "drop-shadow(0 1px 2px black)" }} />
      </svg>}
    </div>
    {!!plan.paths.length && <p className="flex flex-wrap gap-x-4 border-t border-surface-border px-5 py-2 text-[13px] text-slate-400">
      <span>線：走得到</span>
      {plan.paths.some(p => !p.both) && <span>箭頭：只能單向走</span>}
      {plan.paths.some(p => p.auto) && <span>虛線：同一區域，自動相通</span>}
    </p>}
    <RoundBar index={index} round={round} change={setPreview} />
  </div>;
}
