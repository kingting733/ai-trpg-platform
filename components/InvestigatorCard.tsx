"use client";
// The investigator card, phone-game style. Shared by 我的調查員 and 選擇調查員 so
// the two pages can't drift apart (they used to carry a copy each).
// The face shows only WHO it is and how rare; every number lives in the detail.
import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronLeft, ChevronRight, Drama, Hourglass, Pencil, Shirt, Star, Trash2, Trophy, WandSparkles, X } from "lucide-react";
import { MYTHOS_SPELLS, mythosSuccessRate } from "@/lib/game/mythos";
import { itemById, effectText } from "@/lib/game/items";
import { SKILL_ZH_BY_KEY } from "@/lib/game/skills";
import { cleanLook } from "@/lib/game/look";
import { LookArt } from "@/components/LookArt";

export type CardRarity = "Common" | "Rare" | "Epic" | "Legendary";

export interface CharacterCard {
  id: string;
  name: string;
  str: number; con: number; siz: number; dex: number; app: number;
  int: number; pow: number; edu: number; luck: number;
  hp: number; san: number; mp: number;
  total_stats: number;
  rarity: CardRarity;
  skills: Record<string, number> | null;
  occupation: string | null;
  cleared_scenarios?: string[] | null;
  /** 舊神祈願 item bound to this card (items.ts id), if any. */
  equipped_item?: string | null;
  /** 禁咒 keys inscribed on this card (mythos.ts keys). Permanent. */
  mythos_skills?: string[] | null;
  /** 克蘇魯知識 — raises every 禁咒's success rate. Never allocatable. */
  cthulhu_knowledge?: number | null;
  /** 造型 (look.ts). Unset = the occupation picture. Read it with cleanLook. */
  look?: unknown;
  created_at: string;
}

export const OCCUPATION_ICON: Record<string, string> = {
  "記者":     "/reporter.webp",
  "警探":     "/detective.webp",
  "大學生":   "/student.webp",
  "醫生":     "/doctor.webp",
  "黑幫成員": "/gangster.webp",
  "風水師":   "/fengshui.webp",
  "退役軍人": "/veteran.webp",
  "YouTuber": "/youtuber.webp",
  "前邪教成員":"/cultist.webp",
  "賭徒":     "/gambler.webp",
  "走私司機": "/smuggler.webp",
};

// Rarity stays on gold: tiers differ by frame brightness (globals.css .t-*) and
// star count, never by a new hue.
export const RARITY: Record<CardRarity, { zh: string; stars: number }> = {
  Common:    { zh: "普通", stars: 1 },
  Rare:      { zh: "稀有", stars: 2 },
  Epic:      { zh: "史詩", stars: 3 },
  Legendary: { zh: "傳奇", stars: 4 },
};

const STATS = [
  ["str", "力量"], ["con", "體質"], ["siz", "體型"],
  ["dex", "敏捷"], ["app", "外貌"], ["int", "智力"],
  ["pow", "意志"], ["edu", "教育"], ["luck", "幸運"],
] as const;

function Stars({ rarity, size }: { rarity: CardRarity; size: number }) {
  const r = RARITY[rarity] ?? RARITY.Common;
  return (
    <span className="inline-flex gap-0.5 text-gold-light" role="img" aria-label={`稀有度：${r.zh}`}>
      {Array.from({ length: r.stars }, (_, i) => <Star key={i} size={size} fill="currentColor" strokeWidth={0} />)}
    </span>
  );
}

export function CardFace({ card, big = false, fresh = false, busy = false, selected = false }: {
  card: CharacterCard; big?: boolean; fresh?: boolean; busy?: boolean; selected?: boolean;
}) {
  const art = card.occupation ? OCCUPATION_ICON[card.occupation] : undefined;
  const look = cleanLook(card.look);
  const hasSpell = (card.mythos_skills?.length ?? 0) > 0;
  const hasItem = !!itemById(card.equipped_item);
  return (
    <span className={`gcard t-${card.rarity}${big ? " gcard-big" : ""}${selected ? " is-selected" : ""}`}>
      <span className="gcard-in">
        {look ? <span className="gcard-look"><LookArt look={look} small={!big} /></span> : art
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={art} alt="" className="gcard-art" />
          : <span className="absolute inset-x-0 top-[26%] grid place-items-center text-gold/40"><Drama size={56} strokeWidth={1.2} /></span>}
        <span className="gcard-shade" />
        {(card.rarity === "Legendary" || card.rarity === "Epic") && <span className="gcard-sheen" />}
        <span className="gcard-line" />
        {!big && (hasSpell || hasItem) && (
          <span className="absolute top-2.5 right-2.5 flex gap-1">
            {hasSpell && <span className="gbadge" style={{ color: "#c9b0e0" }} title="有禁咒"><WandSparkles size={14} aria-label="有禁咒" /></span>}
            {hasItem && <span className="gbadge text-gold-light" title="有裝備"><BookOpen size={14} aria-label="有裝備" /></span>}
          </span>
        )}
        {selected
          ? <span className="absolute top-2.5 left-2.5 grid place-items-center h-7 w-7 rounded-full bg-gold text-surface-dark"><Check size={17} strokeWidth={3} aria-label="已選擇" /></span>
          : fresh && !big && <span className="absolute top-3 left-3.5 rounded bg-gold text-surface-dark text-xs font-bold px-2 py-0.5">新</span>}
        {busy && (
          <span className="absolute inset-x-0 top-[36%] grid place-items-center">
            <span className="inline-flex items-center gap-1.5 text-[13px] px-3 py-1.5 rounded-full bg-surface-dark border border-gold/50 text-gold-light">
              <Hourglass size={13} strokeWidth={2} /> 出任務中
            </span>
          </span>
        )}
        <span className="absolute inset-x-0 bottom-0 px-3 pb-4 text-center flex flex-col items-center">
          <Stars rarity={card.rarity} size={big ? 18 : 13} />
          <span className={`font-serif font-black text-[#f0e6cf] leading-tight mt-1.5 ${big ? "line-clamp-2 text-2xl" : "block w-full truncate text-base sm:text-lg"}`}>{card.name}</span>
          <span className={`text-gold ${big ? "text-base mt-1" : "text-[13px] mt-0.5"}`}>{card.occupation ?? "調查員"}</span>
        </span>
      </span>
    </span>
  );
}

const TABS = ["屬性", "技能", "裝備", "紀錄"] as const;

/** Everything the face leaves out. `onRename`/`onDelete` return an error message
 *  to show, or null when it worked; leave them out for a read-only view. */
export function CardDetail({ card, scenarioTitles, onClose, onStep, onRename, onDress, onDelete, onPick, pickDisabled }: {
  card: CharacterCard;
  scenarioTitles?: Record<string, string>;
  onClose: () => void;
  /** Move to the previous (-1) or next (1) card. Omit when there is only one. */
  onStep?: (d: number) => void;
  onRename?: (name: string) => Promise<string | null>;
  /** Opens the 換裝間. */
  onDress?: () => void;
  onDelete?: () => Promise<string | null>;
  onPick?: () => void;
  pickDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("屬性");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(card.name);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.documentElement.style.overflow = "hidden";
    return () => { document.documentElement.style.overflow = ""; };
  }, []);
  useEffect(() => { setEditing(false); setConfirming(false); setProblem(null); }, [card.id]);

  const close = () => ref.current?.close();
  const best = Math.max(...STATS.map(([k]) => card[k]));
  const skills = Object.entries(card.skills ?? {}).filter(([, v]) => (v ?? 0) > 0).sort((a, b) => b[1] - a[1]);
  const spells = MYTHOS_SPELLS.filter((s) => (card.mythos_skills ?? []).includes(s.key));
  const item = itemById(card.equipped_item);
  const cleared = card.cleared_scenarios ?? [];

  async function save() {
    const name = draft.trim();
    if (!name) { setProblem("名字不能空白。"); return; }
    if (name === card.name) { setEditing(false); return; }
    setSaving(true); setProblem(null);
    const err = await onRename!(name);
    setSaving(false);
    if (err) setProblem(err); else setEditing(false);
  }
  async function remove() {
    setSaving(true); setProblem(null);
    const err = await onDelete!();
    // On success the parent unmounts this dialog.
    if (err) { setSaving(false); setConfirming(false); setProblem(err); }
  }

  return (
    <dialog ref={ref} className="card-detail" aria-label={`${card.name}的詳細資料`} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) close(); }}
      onKeyDown={(e) => {
        if (editing || saving || !onStep) return;
        if (e.key === "ArrowRight") onStep(1);
        if (e.key === "ArrowLeft") onStep(-1);
      }}>
      <div className="card-detail-body">
        <button type="button" onClick={close} aria-label="關閉" className="icon-btn absolute top-3 right-3 z-20"><X size={20} /></button>

        <div className="flex items-center justify-center gap-3">
          {onStep && <button type="button" disabled={saving} onClick={() => onStep(-1)} aria-label="上一位" className="icon-btn"><ChevronLeft size={22} /></button>}
          <div key={card.id} className="card-detail-face">
            <CardFace card={card} big />
            {onDress && (
              <button type="button" disabled={saving} onClick={onDress}
                className="mt-3 w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg border border-gold/50 text-gold text-[15px] hover:bg-gold/10"><Shirt size={17} />換造型</button>
            )}
          </div>
          {onStep && <button type="button" disabled={saving} onClick={() => onStep(1)} aria-label="下一位" className="icon-btn"><ChevronRight size={22} /></button>}
        </div>

        <div className="min-w-0 flex flex-col">
          {editing ? (
            <form className="flex gap-2 md:pr-12" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <input autoFocus value={draft} maxLength={40} aria-label="新名字" onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditing(false); setProblem(null); } }}
                className="min-w-0 flex-1 h-11 rounded-lg px-3 bg-surface-dark border border-gold/50 text-base text-zinc-100 outline-none focus:border-gold" />
              <button type="submit" disabled={saving} className="h-11 px-4 rounded-lg bg-gold text-surface-dark font-bold text-sm shrink-0 disabled:opacity-60">{saving ? "儲存中" : "儲存"}</button>
            </form>
          ) : (
            <div className="flex items-center gap-1 min-h-[44px] md:pr-12">
              <h2 className="font-serif font-black text-xl text-[#f0e6cf] leading-snug break-words min-w-0">{card.name}</h2>
              {onRename && (
                <button type="button" onClick={() => { setDraft(card.name); setProblem(null); setEditing(true); }} aria-label="改名字" className="icon-btn !border-0 !bg-transparent shrink-0"><Pencil size={15} /></button>
              )}
            </div>
          )}
          {problem && <p role="alert" className="text-sm text-red-300 mt-2">{problem}</p>}

          <dl className="grid grid-cols-3 mt-3 rounded-lg border border-surface-border divide-x divide-surface-border text-center">
            {([["生命", card.hp, "text-emerald-400"], ["理智", card.san, "text-teal-300"], ["魔力", card.mp, "text-sky-400"]] as const).map(([k, v, c]) => (
              <div key={k} className="py-2.5 flex flex-col-reverse">
                <dt className="text-[13px] text-zinc-400">{k}</dt>
                <dd className={`text-2xl font-bold tabular-nums ${c}`}>{v}</dd>
              </div>
            ))}
          </dl>

          <div className="grid grid-cols-4 mt-4 border-b border-surface-border">
            {TABS.map((t) => (
              <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}
                className={`h-11 text-[15px] border-b-2 -mb-px ${tab === t ? "border-gold text-gold font-bold" : "border-transparent text-zinc-400 hover:text-zinc-200"}`}>{t}</button>
            ))}
          </div>

          <div className="pt-4 md:h-[17.5rem] md:overflow-y-auto">
            {tab === "屬性" && (
              <>
                <div className="grid grid-cols-3 gap-x-5 gap-y-4">
                  {STATS.map(([k, zh]) => {
                    const v = card[k], top = v === best;
                    return (
                      <div key={k}>
                        <div className="flex items-baseline justify-between">
                          <span className="text-[13px] text-zinc-400">{zh}</span>
                          <span className={`text-lg font-bold tabular-nums ${top ? "text-gold-light" : "text-zinc-200"}`}>{v}</span>
                        </div>
                        <div className="h-1 mt-1 rounded-full bg-black/50 overflow-hidden">
                          <div className={`h-full rounded-full ${top ? "bg-gold-light" : "bg-gold/50"}`} style={{ width: `${Math.min(100, v)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="text-sm text-zinc-400 mt-5">九項總和 <b className="text-gold">{card.total_stats}</b></p>
              </>
            )}

            {tab === "技能" && (skills.length > 0 ? (
              <ul className="grid gap-3.5">
                {skills.map(([k, v]) => (
                  <li key={k} className="grid grid-cols-[6rem_1fr_3rem] items-center gap-3 text-[15px]">
                    <span className="text-zinc-200">{SKILL_ZH_BY_KEY[k] ?? k.replace(/_/g, " ")}</span>
                    <span className="h-1.5 rounded-full bg-black/50 overflow-hidden"><span className="block h-full rounded-full bg-gold" style={{ width: `${Math.min(100, v)}%` }} /></span>
                    <b className="text-gold text-right tabular-nums">{v}%</b>
                  </li>
                ))}
              </ul>
            ) : <p className="text-zinc-400 text-sm">還沒分配技能點數。</p>)}

            {tab === "裝備" && (item || spells.length > 0 ? (
              <div className="grid gap-4">
                {item && (
                  <div>
                    <p className="font-bold text-gold-light">{item.name}</p>
                    <p className="text-sm text-zinc-300 mt-1 leading-relaxed">{effectText(item)}</p>
                  </div>
                )}
                {spells.map((s) => (
                  <div key={s.key}>
                    <p className="font-bold" style={{ color: "#c9b0e0" }}>禁咒：{s.zh}</p>
                    <p className="text-sm text-zinc-300 mt-1 leading-relaxed">{s.desc}</p>
                    <p className="text-[13px] text-zinc-400 mt-1">克蘇魯知識 {card.cthulhu_knowledge ?? 0}，成功率 {mythosSuccessRate(card.cthulhu_knowledge)}%</p>
                  </div>
                ))}
              </div>
            ) : <p className="text-zinc-400 text-sm">沒有裝備，也沒有禁咒。可以到「舊神祈願」取得。</p>)}

            {tab === "紀錄" && (
              <>
                {cleared.length > 0 ? (
                  <ul className="grid gap-2.5">
                    {cleared.map((sid) => (
                      <li key={sid} className="flex items-start gap-2 text-[15px] text-zinc-200"><Trophy size={16} className="text-gold shrink-0 mt-1" />通關「{scenarioTitles?.[sid] ?? "劇本"}」</li>
                    ))}
                  </ul>
                ) : <p className="text-zinc-400 text-sm">還沒通關任何劇本。</p>}
                <p className="text-sm text-zinc-400 mt-4">{new Date(card.created_at).toLocaleDateString("zh-TW", { year: "numeric", month: "long", day: "numeric" })}獲得</p>
                {onDelete && (
                  <div className="mt-5 pt-4 border-t border-surface-border">
                    {confirming ? (
                      <>
                        <p className="text-sm text-red-200 mb-2.5">刪除後無法復原，確定嗎？</p>
                        <div className="flex gap-2">
                          <button type="button" disabled={saving} onClick={remove} className="h-11 px-5 rounded-lg bg-red-900 text-red-100 text-sm font-bold disabled:opacity-60">{saving ? "刪除中" : "確定刪除"}</button>
                          <button type="button" disabled={saving} onClick={() => setConfirming(false)} className="h-11 px-5 rounded-lg border border-surface-border text-sm text-zinc-200">取消</button>
                        </div>
                      </>
                    ) : (
                      <button type="button" onClick={() => { setProblem(null); setConfirming(true); }} className="h-11 -ml-2 px-2 inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-red-300"><Trash2 size={15} />刪除此卡</button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {onPick && (
            <button type="button" disabled={pickDisabled} onClick={() => { onPick(); close(); }}
              className="mt-5 h-12 rounded-lg bg-gold hover:bg-gold-light text-surface-dark font-serif font-bold text-base disabled:opacity-50 disabled:cursor-not-allowed">
              {pickDisabled ? "出任務中，不能選" : "選這位調查員"}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
