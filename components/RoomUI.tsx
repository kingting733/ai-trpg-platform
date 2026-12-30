"use client";
// How the game room looks: the story as prose, dice as one sentence, the party
// as medallions. Display only — every number here was decided by the server.
import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Brain, Heart, Map as MapIcon, MapPin, Package, Search, Skull, Sparkles, Swords, X, type LucideIcon } from "lucide-react";
import { DiceStage, type DiceStep } from "@/components/DiceStage";
import { OCCUPATION_ICON } from "@/components/InvestigatorCard";
import { SKILL_ZH_BY_KEY } from "@/lib/game/skills";
import { cleanLook } from "@/lib/game/look";
import { LookArt, CROP_HEAD } from "@/components/LookArt";
import { MYTHOS_SPELLS, mythosSuccessRate } from "@/lib/game/mythos";

export interface Character {
  id: string;
  user_id: string;
  name: string;
  hp: number; san: number; mp: number;
  str: number; con: number; siz: number; dex: number; app: number;
  int: number; pow: number; edu: number; luck: number;
  skills: Record<string, number> | null;
  occupation: string | null;
  cthulhu_knowledge?: number | null;
  mythos_skills?: string[] | null;
  /** 造型 (look.ts). Read it with cleanLook. */
  look?: unknown;
}

export interface RollResult {
  requires_check: boolean;
  stat_used:      string | null;
  target:         number | null;  // roll-under value (skill or stat %)
  d100_roll:      number | null;
  outcome:        string | null;
  hp_change:      number;
  san_change:     number;
  consequence_summary: string;
  san_check?: {
    severity_label: string;
    trigger_text?:  string;
    pow:            number;
    roll:           number;
    success:        boolean;
    san_loss:       number;
  } | null;
  attack?: {
    type:          "str" | "fighting";
    skill_label:   string;
    target_name:   string;
    is_npc:        boolean;
    hit:           boolean;
    crit:          boolean;
    dodge_target:  number | null;
    dodge_roll:    number | null;
    dodged:        boolean;
    damage:        number;
    target_hp_after?: number;
    target_died?:  boolean;
  } | null;
}

export interface StoryLogEntry {
  id: string;
  entry_type: "system" | "action" | "gm_response" | "location_media";
  content: string;
  character_id: string | null;
  player_id: string | null;
  created_at: string;
  characters?: { name: string } | null;
  roll_result?: RollResult | null;
  media_url?: string | null;
}

const STATS = [
  ["str", "力量"], ["con", "體質"], ["siz", "體型"], ["dex", "敏捷"], ["app", "外貌"],
  ["int", "智力"], ["pow", "意志"], ["edu", "教育"], ["luck", "幸運"],
] as const;
const STAT_ZH: Record<string, string> = Object.fromEntries(STATS);

// ─── Narration ──────────────────────────────────────────────────────────────
// Inline markup the GM may emit: **bold** plus curated dramatic effect spans
// [[dread]] / [[whisper]] / [[chant]]. Any unrecognized [[...]] marker is
// stripped so raw tags never leak to players.
const FX_TAGS = "dread|whisper|chant|key|eerie";
const FX_SPAN = new RegExp(`(\\*\\*[\\s\\S]+?\\*\\*|\\[\\[(?:${FX_TAGS})\\]\\][\\s\\S]+?\\[\\[\\/(?:${FX_TAGS})\\]\\])`, "g");
const FX_ONE = new RegExp(`^\\[\\[(${FX_TAGS})\\]\\]([\\s\\S]+?)\\[\\[\\/\\1\\]\\]$`);

// A marker the stream has only half delivered (「[[ke」「[[/key]」).
const HALF_MARK = /\[\[\/?[a-zA-Z]*\]?$/;

// The GM also nests them (**[[key]]…[[/key]]**), so the inside is rendered too.
export function renderInline(text: string): ReactNode[] {
  return text.split(FX_SPAN).map((part, j) => {
    let m: RegExpMatchArray | null;
    if ((m = part.match(/^\*\*([\s\S]+?)\*\*$/))) return <strong key={j} className="font-bold">{renderInline(m[1])}</strong>;
    if ((m = part.match(FX_ONE))) return <span key={j} className={`fx-${m[1]}`}>{renderInline(m[2])}</span>;
    // Plain text — strip any stray/typo'd effect markers.
    return part.replace(/\[\[\/?[a-zA-Z]+\]\]/g, "").replace(HALF_MARK, "").replace(/\*\*/g, "");
  });
}

/** A line of --- / *** / [[break]] is a scene break (分段). */
export const isBreak = (para: string) => /^(-{3,}|\*{3,}|\[\[break\]\])$/.test(para);
export const paragraphsOf = (content: string) => content.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

export function Prose({ content, typing }: { content: string; typing?: boolean }) {
  const paras = paragraphsOf(content);
  return (
    <div className="rm-prose">
      {paras.map((para, i) => isBreak(para)
        ? <hr key={i} className="fx-divider" />
        : <p key={i}>{renderInline(para)}{typing && i === paras.length - 1 && <span className="gm-caret" aria-hidden />}</p>)}
    </div>
  );
}

// The server marks system lines with a leading emoji; draw our own icon instead.
const SYS_ICON: Record<string, [LucideIcon, string?]> = {
  "📦": [Package], "🗺": [MapIcon], "📍": [MapPin], "🔍": [Search], "⚡": [Sparkles], "🜏": [Sparkles], "🕊": [Sparkles], "🩹": [Heart],
  "💢": [Swords, "is-hurt"], "💥": [Swords, "is-hurt"], "🌀": [Swords], "✖": [Swords], "☠": [Skull, "is-grim"],
};
function splitMark(content: string): [LucideIcon | null, string, string] {
  const mark = Array.from(content)[0] ?? "", hit = SYS_ICON[mark];
  return hit ? [hit[0], hit[1] ?? "", content.slice(mark.length).replace(/^\uFE0F?\s*/, "")] : [null, "", content];
}
const lifeWords = (s: string) => s.replace(/−(\d+) HP/g, "生命 −$1");

function SystemLine({ content }: { content: string }) {
  const [Icon, tone, text] = splitMark(content);
  return <p className={`rm-sys ${tone}`}>{Icon && <Icon size={15} strokeWidth={2} aria-hidden />}<span>{lifeWords(text)}</span></p>;
}

/** Something found. Author text whose single line breaks ARE the layout (an
 *  11-rule notice) becomes a sheet of paper; a plain sentence stays prose. */
function Found({ entry, onZoom }: { entry: StoryLogEntry; onZoom: (src: string) => void }) {
  const [broken, setBroken] = useState(false);
  const paras = paragraphsOf(entry.content ?? "");
  const first = (paras[0] ?? "").split("\n"), title = first[0].match(/^\*\*(.+?)\*\*$/)?.[1];
  const isNotice = !!title || (entry.content ?? "").trim().split("\n").length >= 3;
  const body = title ? [first.slice(1).join("\n"), ...paras.slice(1)].filter(Boolean).join("\n\n") : entry.content;
  return (
    <>
      {entry.media_url && !broken && (
        <button type="button" className="rm-photo" onClick={() => onZoom(entry.media_url!)} aria-label="放大看圖片">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={entry.media_url} alt="發現的東西" onError={() => setBroken(true)} />
        </button>
      )}
      {!entry.content ? null
        : isNotice ? <figure className="rm-paper">{title && <figcaption>{renderInline(title)}</figcaption>}{body && <p>{renderInline(body)}</p>}</figure>
        : splitMark(entry.content)[0] ? <SystemLine content={entry.content} />
        : <Prose content={entry.content} />}
    </>
  );
}

// ─── Dice: one die and one plain sentence ───────────────────────────────────
const OUTCOME: Record<string, [string, string]> = {
  critical_success: ["大成功", "rm-o-crit"], success: ["成功", "rm-o-ok"],
  failure: ["失敗", "rm-o-bad"], critical_failure: ["大失敗", "rm-o-fumble"],
};
const Loss = ({ children }: { children: ReactNode }) => <b className="text-[#f08a7f]">{children}</b>;
const signed = (label: string, n: number) => n < 0 ? <Loss> {label} −{-n}</Loss> : <b> {label} +{n}</b>;

function attackDetail(a: NonNullable<RollResult["attack"]>) {
  return [
    a.hit && !a.crit && a.dodge_roll != null ? `對方閃避擲出 ${a.dodge_roll}，要 ${a.dodge_target} 以下，${a.dodged ? "閃過了" : "沒閃過"}。` : "",
    // An NPC's remaining life is the GM's business; a teammate's is not a secret.
    a.damage > 0 && a.target_hp_after != null && !a.is_npc ? `${a.target_name}生命剩 ${a.target_hp_after}。` : "",
    a.target_died ? `${a.target_name}倒下。` : "",
  ].join("");
}

const isSpell = (name: string) => MYTHOS_SPELLS.some((m) => m.zh === name);
const minus = (label: string, n: number) => n > 0 ? `${label} −${n}` : "";

/** The throws behind one action, in the order they happen: the action itself,
 *  the target's dodge, then the character's nerve. */
export function diceSteps(roll: RollResult | null | undefined): DiceStep[] {
  if (!roll?.requires_check) return [];
  const steps: DiceStep[] = [], a = roll.attack, sc = roll.san_check;
  const hurt = a && a.damage > 0 ? `傷害 ${a.damage}` : undefined;
  if (roll.d100_roll != null && roll.target != null) {
    const used = roll.stat_used ?? "", spell = isSpell(used), o = roll.outcome ?? "failure";
    const dodging = !!a?.hit && !a.crit && a.dodge_roll != null;
    steps.push({
      label: STAT_ZH[used.toLowerCase()] ?? used, roll: roll.d100_roll, target: roll.target, look: spell ? "spell" : "normal",
      mood: o === "critical_success" ? "crit" : o === "success" ? "ok" : o === "critical_failure" ? "fumble" : "bad",
      verdict: spell && o === "critical_failure" ? "反噬" : a?.crit ? "重擊" : a?.hit ? "打中了" : a && o === "failure" ? "落空" : (OUTCOME[o] ?? OUTCOME.failure)[0],
      note: dodging ? "對方要閃避" : undefined, gain: dodging ? undefined : hurt,
      loss: [minus("生命", -roll.hp_change), minus("理智", -roll.san_change)].filter(Boolean).join("，") || undefined,
    });
    if (dodging) steps.push({
      label: `${a!.target_name}閃避`, roll: a!.dodge_roll!, target: a!.dodge_target ?? 0, look: "foe",
      mood: a!.dodged ? "ok" : "bad", verdict: a!.dodged ? "閃過了" : "沒閃過", gain: hurt,
    });
  }
  if (sc) steps.push({
    label: "理智", roll: sc.roll, target: sc.pow, look: "nerve", mood: sc.success ? "ok" : "fumble",
    verdict: sc.success ? "撐住了" : "失守", loss: minus("理智", sc.san_loss) || undefined,
  });
  return steps;
}

/** What the story keeps of a roll. */
function RollLines({ roll }: { roll: RollResult }) {
  const used = roll.stat_used ?? "", name = STAT_ZH[used.toLowerCase()] ?? used, sc = roll.san_check;
  const [word, tone] = OUTCOME[roll.outcome ?? ""] ?? ["", "rm-o-bad"];
  // The summary opens with the outcome and closes with the loss; both have a place of their own here.
  const note = lifeWords((roll.consequence_summary ?? "")
    .replace(/^(大成功|成功|大失敗|失敗)(\s*—\s*|。$)/, "")
    .replace(/（(生命|理智) −\d+）(?=。?$)/, "")).trim();
  const detail = roll.attack ? attackDetail(roll.attack) : "";
  return (
    <div className="mt-3 grid gap-2.5">
      {roll.d100_roll != null && (
        <div className={`rm-roll ${tone}`}>
          <span className="rm-d100">{roll.d100_roll}</span>
          <span>
            <b>{name}{word}</b><span className="rm-roll-note">擲出 {roll.d100_roll}，要 {roll.target} 以下</span>
            {(note || detail || roll.hp_change !== 0 || roll.san_change !== 0) && (
              <span className="rm-roll-more">
                {note && (/[。！？）]$/.test(note) ? note : `${note}。`)}{detail}
                {roll.hp_change !== 0 && signed("生命", roll.hp_change)}
                {roll.san_change !== 0 && signed("理智", roll.san_change)}
              </span>
            )}
          </span>
        </div>
      )}
      {sc && (
        <div className={`rm-roll ${sc.success ? "rm-o-ok" : "rm-o-fumble"}`}>
          <span className="rm-d100">{sc.roll}</span>
          <span>
            <b>理智{sc.success ? "撐住了" : "失守"}</b><span className="rm-roll-note">擲出 {sc.roll}，要 {sc.pow} 以下</span>
            <span className="rm-roll-more">{sc.severity_label}{sc.trigger_text && `，目睹了「${sc.trigger_text}」`}。{sc.san_loss > 0 && <Loss> 理智 −{sc.san_loss}</Loss>}</span>
          </span>
        </div>
      )}
    </div>
  );
}

export function StoryBeat({ entry, who, isMe, rolling, onRolled, onVerdict, onZoom }: {
  entry: StoryLogEntry; who?: Character; isMe: boolean; onZoom: (src: string) => void;
  /** The dice of this action are being thrown right now. */
  rolling?: boolean; onRolled?: () => void; onVerdict?: (s: DiceStep) => void;
}) {
  if (entry.entry_type === "gm_response") return <Prose content={entry.content} />;
  if (entry.entry_type === "system") return <SystemLine content={entry.content} />;
  if (entry.entry_type === "location_media") return <Found entry={entry} onZoom={onZoom} />;
  const name = who?.name ?? entry.characters?.name ?? "調查員";
  return (
    <div className="rm-deed">
      <span className="rm-medal rm-medal-plain" style={{ width: 38, height: 38 }}><Face name={name} occupation={who?.occupation} look={who?.look} size={38} /></span>
      <div className="min-w-0">
        <p className="text-sm text-gold font-bold">{isMe ? "你" : name}</p>
        <p className="text-[15px] sm:text-base text-zinc-100 leading-relaxed break-words">{entry.content}</p>
        {entry.roll_result?.requires_check && !rolling && <RollLines roll={entry.roll_result} />}
      </div>
      {rolling && <div className="col-span-2"><DiceStage steps={diceSteps(entry.roll_result)} onVerdict={onVerdict} onDone={() => onRolled?.()} /></div>}
    </div>
  );
}

// ─── Investigators ──────────────────────────────────────────────────────────
export const LOW_HP = 3, LOW_SAN = 15;
export const maxOf = (c: Character) => ({
  hp: Math.max(1, Math.floor((c.con + c.siz) / 10)), san: Math.max(1, c.pow), mp: Math.max(1, Math.floor(c.pow / 5)),
});
export const conditionOf = (c: Character) =>
  c.hp <= 0 ? "倒下" : c.san <= 0 ? "發瘋" : c.hp <= LOW_HP ? "重傷" : c.san <= LOW_SAN ? "快崩潰" : "";

function Face({ name, occupation, look, size }: { name: string; occupation?: string | null; look?: unknown; size: number }) {
  const own = cleanLook(look);
  if (own) return <span className="rm-face rm-face-look"><LookArt look={own} crop={CROP_HEAD} /></span>;
  const src = OCCUPATION_ICON[occupation ?? ""];
  return src
    ? <span className="rm-face"><Image src={src} alt="" width={size * 2} height={size * 2} /></span>
    : <span className="rm-face-letter" style={{ fontSize: size * 0.4 }} aria-hidden>{Array.from(name)[0]}</span>;
}

/** Portrait with two half rings: left = 生命, right = 理智. */
export function Medallion({ c, size, active }: { c: Character; size: number; active?: boolean }) {
  const dead = c.hp <= 0 || c.san <= 0, max = maxOf(c), half = Math.PI * 47;
  const arc = (part: number) => `${Math.max(0, Math.min(1, part)) * (half - 14)} 999`;
  const L = "M46 97 A47 47 0 0 1 46 3", R = "M54 97 A47 47 0 0 0 54 3";
  return (
    <span className={`rm-medal ${active ? "is-active" : ""} ${dead ? "is-dead" : ""}`} style={{ width: size, height: size }}>
      <Face name={c.name} occupation={c.occupation} look={c.look} size={size} />
      <svg viewBox="0 0 100 100" aria-hidden>
        <g fill="none" strokeWidth="5" strokeLinecap="round">
          <path d={L} stroke="#2a2010" /><path d={R} stroke="#2a2010" />
          {c.hp > 0 && <path d={L} stroke="#d0574b" strokeDasharray={arc(c.hp / max.hp)} className={c.hp <= LOW_HP ? "rm-ring-low" : ""} />}
          {c.san > 0 && <path d={R} stroke="#5fb9ac" strokeDasharray={arc(c.san / max.san)} className={c.san <= LOW_SAN ? "rm-ring-low" : ""} />}
        </g>
      </svg>
      {dead && <Skull size={size * 0.4} strokeWidth={1.6} className="rm-medal-skull" aria-hidden />}
    </span>
  );
}

export function TeamStrip({ team, meId, activeId, onOpen }: {
  team: Character[]; meId?: string; activeId?: string; onOpen: (id: string) => void;
}) {
  return (
    <section aria-label="隊伍" className="rm-team">
      {team.map((c) => {
        const on = c.id === activeId, me = c.id === meId, condition = conditionOf(c);
        return (
          <button key={c.id} type="button" onClick={() => onOpen(c.id)} className={`rm-mate ${on ? "is-on" : ""}`}
            aria-label={`${me ? "你，" : ""}${c.name}，生命 ${c.hp}，理智 ${c.san}${condition && `，${condition}`}${on ? "，現在輪到這位" : ""}`}>
            <Medallion c={c} size={60} active={on} />
            <span className="rm-mate-text">
              <span className="rm-mate-name">{me ? <>你<span className="hidden lg:inline">，{c.name}</span></> : c.name}</span>
              <span className="inline-flex items-center gap-2 tabular-nums text-[13px]">
                <span className={`inline-flex items-center gap-1 ${c.hp <= LOW_HP ? "text-[#f08a7f]" : "text-zinc-300"}`}><Heart size={12} className="text-[#d0574b]" fill="currentColor" aria-hidden />{c.hp}</span>
                <span className={`inline-flex items-center gap-1 ${c.san <= LOW_SAN ? "text-[#f08a7f]" : "text-zinc-300"}`}><Brain size={13} className="text-[#5fb9ac]" aria-hidden />{c.san}</span>
              </span>
              {condition && <span className="rm-mate-status">{condition}</span>}
            </span>
          </button>
        );
      })}
    </section>
  );
}

// ─── Pop-ups ────────────────────────────────────────────────────────────────
/** Native <dialog>: Esc, focus and the backdrop come with it. Bottom sheet on a
 *  phone, centred card on a desktop, `side` = drawer. */
export function Sheet({ title, onClose, children, side }: { title: ReactNode; onClose: () => void; children: ReactNode; side?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className={`rm-sheet ${side ? "rm-sheet-side" : ""}`} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <div className="rm-sheet-in">
        <header className="flex items-center justify-between gap-3 mb-4 shrink-0">
          <h2 className="font-serif font-black text-gold-light text-xl min-w-0 break-words">{title}</h2>
          <button type="button" aria-label="關閉" className="icon-btn" onClick={() => ref.current?.close()}><X size={20} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className="rm-lightbox" aria-label="發現的圖片" onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="發現的東西" />
      <button type="button" aria-label="關閉" className="icon-btn" onClick={() => ref.current?.close()}><X size={20} /></button>
    </dialog>
  );
}

const Bar = ({ label, value, max, color }: { label: string; value: number; max: number; color: string }) => (
  <div>
    <div className="flex justify-between text-sm mb-1"><span className="text-zinc-300">{label}</span><b className="tabular-nums text-zinc-100">{value}<span className="font-normal text-zinc-400"> / {max}</span></b></div>
    <div className="h-2 rounded-full bg-[#0a0805] overflow-hidden"><div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, background: color }} /></div>
  </div>
);

export function CharacterSheet({ c, place, order, onClose }: { c: Character; place: string | null; order: number; onClose: () => void }) {
  const max = maxOf(c), condition = conditionOf(c);
  const skills = Object.entries(c.skills ?? {}).filter(([, v]) => (v ?? 0) > 0).sort((a, b) => b[1] - a[1]);
  const spells = MYTHOS_SPELLS.filter((s) => c.mythos_skills?.includes(s.key));
  return (
    <Sheet title={c.name} onClose={onClose}>
      <div className="flex items-center gap-5 mb-6">
        <Medallion c={c} size={104} />
        <div className="flex-1 grid gap-3">
          <Bar label="生命" value={c.hp} max={max.hp} color="#d0574b" />
          <Bar label="理智" value={c.san} max={max.san} color="#5fb9ac" />
          <Bar label="魔力" value={c.mp} max={max.mp} color="#c9a96e" />
        </div>
      </div>
      <p className="text-sm text-zinc-300 mb-6">
        {[c.occupation, place && `人在${place}`, `每回合第 ${order} 個行動`].filter(Boolean).join("，")}。{condition && <Loss>{condition}。</Loss>}
      </p>
      <h3 className="rm-h3">技能</h3>
      {skills.length > 0
        ? <ul className="grid grid-cols-2 gap-x-6 mb-6">{skills.map(([k, v]) => <li key={k} className="rm-stat"><span>{SKILL_ZH_BY_KEY[k] ?? k.replace(/_/g, " ")}</span><b>{v}</b></li>)}</ul>
        : <p className="text-sm text-zinc-400 mb-6">還沒有分配技能。</p>}
      {spells.length > 0 && (
        <>
          <h3 className="rm-h3">禁咒</h3>
          <ul className="mb-6 grid gap-2">
            {spells.map((s) => <li key={s.key} className="text-sm text-zinc-300"><b className="text-[#c9b0e0]">{s.zh}</b>，成功率 {mythosSuccessRate(c.cthulhu_knowledge)}%<span className="block text-[13px] text-zinc-400">{s.desc}</span></li>)}
            <li className="text-[13px] text-zinc-400">克蘇魯知識 {c.cthulhu_knowledge ?? 0}</li>
          </ul>
        </>
      )}
      <h3 className="rm-h3">屬性</h3>
      <ul className="grid grid-cols-3 gap-x-6">{STATS.map(([k, label]) => <li key={k} className="rm-stat"><span>{label}</span><b>{c[k]}</b></li>)}</ul>
    </Sheet>
  );
}
