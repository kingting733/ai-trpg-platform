"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, ArrowRight, BookOpen, Check, MessageCircle, Moon, Sparkles, Swords, X, type LucideIcon } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  INTERLUDE_MISSIONS,
  INTERLUDE_WEEKLY_GROWTH_CAP,
  missionByKey,
  bestRelevantSkill,
  successRate,
  pointsFor,
  type InterludeMission,
} from "@/lib/game/interlude";
import { CardFace, type CharacterCard } from "@/components/InvestigatorCard";
import { GrowthRollReveal, type Growth } from "@/components/GrowthRollReveal";
import { SKILL_ZH_BY_KEY, currentSkillValue } from "@/lib/game/skills";
import { PRAY_COST, applyPointsMult, applyRateBonus, computeMissionModifiers, effectText, itemById } from "@/lib/game/items";

const MISSION_ICON: Record<string, LucideIcon> = {
  night_patrol: Moon,
  case_research: BookOpen,
  rumor_gathering: MessageCircle,
  physical_training: Swords,
};

interface ActiveMission {
  id: string; card_id: string; mission_type: string;
  success_rate: number; points_on_success: number; started_at: string; claimable_at: string;
}
interface Outcome {
  roll: number; success: boolean; points: number; growth: Growth | null; narration: string;
}
interface HistoryRow {
  id: string; card_id: string; mission_type: string; cancelled: boolean;
  claimed_at: string; outcome: Outcome | null;
}

/** Same maths as /api/interlude/dispatch, so the numbers shown are the real ones. */
function odds(card: CharacterCard, m: InterludeMission, skill: string) {
  const mods = computeMissionModifiers(card.equipped_item ?? null, m.key);
  const value = currentSkillValue(skill, card.skills, { dex: card.dex ?? 50, app: card.app ?? 50 });
  const points = applyPointsMult(pointsFor(value), mods.pointsMult);
  return { value, rate: applyRateBonus(successRate(value), mods.rateBonus), points, failPoints: Math.ceil(points * mods.failFloor) };
}
const bestSkill = (card: CharacterCard, m: InterludeMission) => bestRelevantSkill(card, m).key;
const bestMission = (card: CharacterCard) =>
  [...INTERLUDE_MISSIONS].sort((a, b) => odds(card, b, bestSkill(card, b)).rate - odds(card, a, bestSkill(card, a)).rate)[0].key;

const DAY = 24 * 60 * 60 * 1000;
/** 「明天下午 3:05」 */
function clock(t: number) {
  const d = new Date(t), h = d.getHours();
  const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY);
  const day = days <= 0 ? "今天" : days === 1 ? "明天" : `${d.getMonth() + 1}月${d.getDate()}日`;
  const part = h < 5 ? "凌晨" : h < 12 ? "早上" : h < 13 ? "中午" : h < 18 ? "下午" : "晚上";
  return `${day}${part} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function countdown(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [s / 3600, (s % 3600) / 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");
}

export default function InterludePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [points, setPoints] = useState(0);
  const [cards, setCards] = useState<CharacterCard[]>([]);
  const [inRoomIds, setInRoomIds] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<ActiveMission | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [cardId, setCardId] = useState("");
  // null = the best fit for the chosen card.
  const [pickedMission, setPickedMission] = useState<string | null>(null);
  const [pickedSkill, setPickedSkill] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ outcome: Outcome; cardId: string } | null>(null);
  const [now, setNow] = useState(Date.now());

  async function load() {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push("/login"); return; }
    const [{ data: u }, { data: cardRows }, { data: missions }, { data: inRooms }, { data: hist }] = await Promise.all([
      supabase.from("users").select("points").eq("id", user.id).single(),
      supabase.from("character_cards").select("*").eq("user_id", user.id).order("created_at", { ascending: false }),
      supabase.from("card_missions").select("id,card_id,mission_type,success_rate,points_on_success,started_at,claimable_at").is("claimed_at", null).eq("user_id", user.id),
      supabase.from("characters").select("source_card_id, rooms!inner(status)").eq("user_id", user.id).in("rooms.status", ["waiting", "in_progress"]),
      supabase.from("card_missions").select("id,card_id,mission_type,cancelled,claimed_at,outcome").not("claimed_at", "is", null).eq("cancelled", false).eq("user_id", user.id).order("claimed_at", { ascending: false }).limit(3),
    ]);
    const list = (cardRows as CharacterCard[]) ?? [];
    const busy = new Set<string>((inRooms ?? []).map((r: any) => r.source_card_id).filter(Boolean));
    setPoints(u?.points ?? 0);
    setCards(list);
    setInRoomIds(busy);
    setActive((missions?.[0] as ActiveMission) ?? null);
    setHistory((hist as HistoryRow[]) ?? []);
    setCardId((prev) => (list.some((c) => c.id === prev && !busy.has(c.id)) ? prev : (list.find((c) => !busy.has(c.id)) ?? list[0])?.id ?? ""));
    setNow(Date.now());
    setLoading(false);
  }
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  /** POST, then refresh. Returns the reply, or null when it failed (the reason is on screen). */
  async function send(path: string, body: object, fallback: string) {
    if (working) return null;
    setWorking(true); setError(null);
    try {
      const res = await fetch(`/api/interlude/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? fallback); return null; }
      await load();
      return data;
    } catch (err) {
      console.error(`[interlude] ${path} failed:`, err);
      setError("網路錯誤，請再試一次。");
      return null;
    } finally {
      setWorking(false);
    }
  }

  function chooseCard(id: string) {
    setCardId(id); setPickedMission(null); setPickedSkill(null); setPicking(false); setError(null);
  }

  if (loading) return <p className="text-center text-zinc-400 py-24">載入幕間任務中…</p>;

  const header = (
    <header className="flex items-end justify-between gap-4 mb-5">
      <h1 className="font-serif font-black text-gold text-3xl sm:text-4xl tracking-wide">幕間任務</h1>
      <p className="text-right text-sm text-zinc-300">
        <b className="text-gold-light text-xl tabular-nums">{points}</b> 點
        {points >= PRAY_COST
          ? <Link href="/pray" className="block text-[13px] text-gold-light underline underline-offset-4">可以去祈願了</Link>
          : <span className="block text-[13px] text-zinc-400">再 {PRAY_COST - points} 點可祈願</span>}
      </p>
    </header>
  );

  if (cards.length === 0) return (
    <div className="max-w-5xl mx-auto">
      {header}
      <div className="text-center py-16 rounded-xl border border-surface-border bg-surface">
        <p className="text-zinc-300 mb-5">你還沒有調查員，先抽一位再來派任務。</p>
        <Link href="/characters" className="il-btn px-7">去抽調查員 <ArrowRight size={17} /></Link>
      </div>
    </div>
  );

  const card = cards.find((c) => c.id === cardId) ?? cards[0];
  const best = bestMission(card);
  const mission = missionByKey(pickedMission ?? best)!;
  const skill = pickedSkill && mission.skills.includes(pickedSkill) ? pickedSkill : bestSkill(card, mission);
  const chance = odds(card, mission, skill);
  const item = itemById(card.equipped_item);
  const allInRooms = cards.every((c) => inRoomIds.has(c.id));

  const start = active ? new Date(active.started_at).getTime() : 0;
  const end = active ? new Date(active.claimable_at).getTime() : 0;
  const walking = !!active && end > now;
  const progress = active ? Math.max(0, Math.min(100, ((now - start) / (end - start)) * 100)) : 0;
  const awayName = cards.find((c) => c.id === active?.card_id)?.name ?? "調查員";
  const awayMission = active ? missionByKey(active.mission_type)?.name ?? "任務" : "";
  const problem = error && <p role="alert" className="text-sm text-red-300">{error}</p>;

  async function claim() {
    if (!active) return;
    const { id, card_id } = active;
    const data = await send("claim", { missionId: id }, "領取失敗。");
    if (!data) return;
    if (data.outcome) setResult({ outcome: data.outcome, cardId: card_id });
    else setError("這個任務已經結束了。");
    setPickedMission(null); setPickedSkill(null);
  }
  async function cancel() {
    if (active && await send("cancel", { missionId: active.id }, "取消失敗。")) setAsking(false);
  }

  return (
    <div className="max-w-5xl mx-auto">
      {header}

      {active ? (
        <>
          <div className="rounded-xl overflow-hidden border border-surface-border bg-surface">
            <Scene mission={active.mission_type} walking={walking} className="h-[250px] sm:h-[320px]" />
            <div className="px-5 pt-5 pb-6 text-center">
              {walking ? (
                <>
                  <p className="text-[15px] text-zinc-200"><b className="text-gold-light">{awayName}</b> 正在進行「{awayMission}」</p>
                  <p className="font-serif font-black text-4xl sm:text-5xl text-[#f0e6cf] tabular-nums mt-1.5">{countdown(end - now)}</p>
                  <p className="text-sm text-zinc-300 mt-1.5">{clock(end)} 回來</p>
                  <div className="h-1.5 rounded-full bg-black/60 overflow-hidden mt-4 max-w-md mx-auto" role="progressbar" aria-label="任務進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
                    <div className="h-full bg-gold rounded-full" style={{ width: `${Math.max(1, progress)}%` }} />
                  </div>
                </>
              ) : (
                <>
                  <p className="font-serif font-black text-2xl sm:text-3xl text-gold-light">{awayName}回來了</p>
                  <p className="text-sm text-zinc-300 mt-1.5 mb-5">「{awayMission}」結束了，看看有什麼收穫。</p>
                  <button type="button" onClick={claim} disabled={working} className="il-btn is-glowing px-12">{working ? "領取中…" : "領取成果"}</button>
                </>
              )}
              {problem && <div className="mt-4">{problem}</div>}
            </div>
          </div>
          {walking && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-zinc-300">成功率 {active.success_rate}%，成功可得 {active.points_on_success} 點。關掉網頁也會繼續。</p>
              {asking ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-red-200">現在叫回來就沒有獎勵。</span>
                  <button type="button" onClick={cancel} disabled={working} className="h-11 px-4 rounded-lg bg-red-900 text-red-100 text-sm font-bold disabled:opacity-60">{working ? "處理中…" : "叫回來"}</button>
                  <button type="button" onClick={() => setAsking(false)} disabled={working} className="il-line px-4">繼續任務</button>
                </div>
              ) : (
                <button type="button" onClick={() => setAsking(true)} className="h-11 text-sm text-zinc-400 underline underline-offset-4 hover:text-red-300">提早叫回來</button>
              )}
            </div>
          )}
          <History rows={history} cards={cards} />
        </>
      ) : (
        <>
          <Scene mission={mission.key} walking={false} className="h-[170px] sm:h-[210px] rounded-xl" />
          <p className="text-sm text-zinc-300 mt-3 mb-6">派一位調查員出門 24 小時，賺點數，也可能練強一項技能。</p>

          <div className="grid gap-6 md:grid-cols-[190px_minmax(0,1fr)] md:gap-8 items-start">
            <section aria-label="調查員" className="grid grid-cols-[116px_minmax(0,1fr)] md:grid-cols-1 gap-4 items-center">
              <button type="button" onClick={() => setPicking(true)} aria-label={`目前是${card.name}，換人`} className="gtap il-slot"><CardFace card={card} /></button>
              <div className="min-w-0">
                <p className="md:hidden font-serif font-black text-lg text-[#f0e6cf] leading-snug break-words">{card.name}</p>
                <p className="text-sm text-zinc-300 mt-1 md:mt-0">
                  {item
                    ? <><span className="text-gold-light">{item.name}</span><span className="block text-[13px] text-zinc-400 mt-0.5">{effectText(item)}</span></>
                    : "沒有裝備"}
                </p>
                <button type="button" onClick={() => setPicking(true)} className="il-line mt-3 px-5 md:w-full"><ArrowLeftRight size={15} />換人</button>
              </div>
            </section>

            <section aria-label="任務" className="grid gap-2.5">
              {INTERLUDE_MISSIONS.map((m) => {
                const on = m.key === mission.key, sk = on ? skill : bestSkill(card, m), y = odds(card, m, sk), Icon = MISSION_ICON[m.key] ?? BookOpen;
                return (
                  <div key={m.key} className={`il-mission ${on ? "is-on" : ""}`}>
                    <button type="button" aria-pressed={on} onClick={() => { setPickedMission(m.key); setPickedSkill(null); }} className="w-full text-left flex items-center gap-3.5 px-4 py-3.5">
                      <Icon size={22} strokeWidth={1.7} className={`shrink-0 ${on ? "text-gold-light" : "text-zinc-400"}`} />
                      <span className="min-w-0 flex-1">
                        <span className="font-serif font-bold text-[17px] text-[#f0e6cf]">
                          {m.name}{m.key === best && <span className="ml-2 font-sans text-xs font-semibold text-emerald-300">最適合</span>}
                        </span>
                        <span className="block text-[13px] text-zinc-300 mt-0.5">{on ? `練${SKILL_ZH_BY_KEY[sk] ?? sk}` : `可練${m.skills.map((s) => SKILL_ZH_BY_KEY[s] ?? s).join("、")}`}</span>
                      </span>
                      <span className="text-right shrink-0">
                        <b className={`text-xl tabular-nums ${on ? "text-gold-light" : "text-zinc-200"}`}>{y.rate}%</b>
                        <span className="block text-[13px] text-zinc-400">{y.points} 點</span>
                      </span>
                    </button>
                    {on && (
                      <div className="px-4 pb-4">
                        <p className="text-[13px] text-zinc-400 mb-2">想練哪一項？數字低的比較難成功，但更容易成長。</p>
                        <div role="group" aria-label="練習的技能" className="flex flex-wrap gap-2">
                          {m.skills.map((s) => (
                            <button key={s} type="button" aria-pressed={s === skill} onClick={() => { setPickedMission(m.key); setPickedSkill(s); }}
                              className={`h-11 px-4 rounded-lg border text-sm ${s === skill ? "border-gold bg-gold/15 text-gold-light font-bold" : "border-surface-border text-zinc-300 hover:border-gold/50"}`}>
                              {SKILL_ZH_BY_KEY[s] ?? s} {odds(card, m, s).value}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              <details className="il-rules mt-1">
                <summary>成功和失敗會怎樣？</summary>
                <ul className="text-sm text-zinc-300 leading-relaxed mt-2 grid gap-1.5">
                  <li>成功：得到全部點數，再擲一次骰，擲贏技能就 +1。</li>
                  <li>失敗：這次得到 {chance.failPoints} 點，沒有其他損失。</li>
                  <li>每位調查員 7 天內最多成長 {INTERLUDE_WEEKLY_GROWTH_CAP} 次。</li>
                  <li>一次只能派一位。出門時不能帶他進房間。</li>
                </ul>
              </details>
            </section>
          </div>

          <History rows={history} cards={cards} hideGrowth={!!result} />

          <div className="il-go">
            <div className="px-4 py-3">
              {problem && <div className="mb-2">{problem}</div>}
              <div className="flex items-center gap-4">
                <p className="min-w-0 flex-1 text-sm text-zinc-300">
                  <span className="block truncate font-bold text-zinc-100">{card.name}，{mission.name}</span>
                  {allInRooms ? "所有調查員都在冒險中，暫時不能派出。" : <>成功率 {chance.rate}%，{chance.points} 點</>}
                </p>
                <button type="button" disabled={working || inRoomIds.has(card.id)} className="il-btn px-7 sm:px-10 shrink-0"
                  onClick={async () => { if (await send("dispatch", { cardId: card.id, missionType: mission.key, growthSkill: skill }, "出發失敗。")) window.scrollTo(0, 0); }}>
                  {working ? "出發中…" : <>出發 <ArrowRight size={17} /></>}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {picking && !active && <Roster cards={cards} inRoomIds={inRoomIds} chosen={card.id} onPick={chooseCard} onClose={() => setPicking(false)} />}
      {result && (
        <Result outcome={result.outcome} total={points} onClose={() => setResult(null)} onPray={() => router.push("/pray")}
          onAgain={() => { if (cards.some((c) => c.id === result.cardId) && !inRoomIds.has(result.cardId)) chooseCard(result.cardId); setResult(null); }} />
      )}
    </div>
  );
}

/** One mission = one place, and one lantern-lit investigator walking through it. */
function Scene({ mission, walking, className = "" }: { mission: string; walking: boolean; className?: string }) {
  const src = `/interlude/bg-${mission}.webp`;
  return (
    <div className={`il-scene ${walking ? "is-walking" : ""} ${className}`} role="img" aria-label={`${missionByKey(mission)?.name ?? "任務"}的場景，提燈的調查員${walking ? "正在走路" : "站著"}`}>
      <div key={mission} className="il-track" style={{ ["--loop" as string]: mission === "physical_training" ? "22s" : "20s" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {[0, 1, 2, 3].map((n) => <img key={n} src={src} alt="" className={n % 2 ? "is-mirror" : ""} />)}
      </div>
      <div className="il-shade" />
      <div className="il-walker"><span className="il-lamp" /><span className="il-step"><span className="il-body" /></span></div>
    </div>
  );
}

function Sheet({ label, onClose, children, wide }: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.documentElement.style.overflow = "hidden";
    return () => { document.documentElement.style.overflow = ""; };
  }, []);
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} aria-label={label} onClose={onClose} onClick={(e) => { if (e.target === ref.current) close(); }} className={`il-sheet ${wide ? "is-wide" : ""}`}>
      <div className="relative p-5 sm:p-7">
        <button type="button" aria-label="關閉" onClick={close} className="icon-btn !absolute top-3 right-3 z-10"><X size={20} /></button>
        {children}
      </div>
    </dialog>
  );
}

function Roster({ cards, inRoomIds, chosen, onPick, onClose }: {
  cards: CharacterCard[]; inRoomIds: Set<string>; chosen: string; onPick: (id: string) => void; onClose: () => void;
}) {
  return (
    <Sheet label="選擇調查員" onClose={onClose} wide>
      <h2 className="font-serif font-black text-gold text-xl pr-12">派誰去？</h2>
      <p className="text-sm text-zinc-300 mt-1 mb-5">冒險中的調查員不能派出。</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        {cards.map((c) => {
          const busy = inRoomIds.has(c.id);
          return (
            <button key={c.id} type="button" disabled={busy} aria-pressed={c.id === chosen} aria-label={`${c.name}，${c.occupation ?? "調查員"}${busy ? "，冒險中" : ""}`}
              onClick={() => onPick(c.id)} className={`gtap ${busy ? "opacity-60" : ""}`}>
              <span className="relative block">
                <CardFace card={c} selected={c.id === chosen && !busy} />
                {busy && <span className="absolute inset-x-0 top-[38%] grid place-items-center"><span className="text-[13px] px-3 py-1.5 rounded-full bg-surface-dark border border-gold/50 text-gold-light">冒險中</span></span>}
              </span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

function useCountUp(to: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setN(to); return; }
    const t0 = performance.now(); let id = 0;
    const tick = () => { const p = Math.min(1, (performance.now() - t0) / 900); setN(Math.round(to * (1 - (1 - p) ** 3))); if (p < 1) id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    // A background tab draws no frames; the number must still end up right.
    const finish = setTimeout(() => setN(to), 1200);
    return () => { cancelAnimationFrame(id); clearTimeout(finish); };
  }, [to]);
  return n;
}

/** The server has already rolled and saved everything; this only shows it. */
function Result({ outcome, total, onAgain, onPray, onClose }: { outcome: Outcome; total: number; onAgain: () => void; onPray: () => void; onClose: () => void }) {
  const { success, growth, narration, points } = outcome;
  const [rolled, setRolled] = useState(!(growth && !growth.capped && typeof growth.d100 === "number"));
  const shown = useCountUp(points);
  const grew = (growth?.gain ?? 0) > 0;
  return (
    <Sheet label="任務成果" onClose={onClose}>
      <div className="text-center pt-6">
        <span className={`il-stamp ${success ? "text-gold-light border-gold" : "text-zinc-300 border-zinc-500"}`}>{success ? "任務成功" : "不太順利"}</span>
        <p className="text-[15px] leading-loose text-zinc-200 mt-6 text-left">{narration}</p>
        <p className="mt-5 font-serif font-black text-gold-light text-4xl tabular-nums">＋{shown}<span className="text-base font-bold ml-1.5">點</span></p>
        {!success && <p className="text-sm text-zinc-300 mt-3">這次沒有成長，但也沒有任何損失。</p>}
        {growth && (
          <div className="mt-6 pt-5 border-t border-surface-border">
            {growth.capped ? <p className="text-sm text-zinc-300">這位調查員 7 天內已經成長 {INTERLUDE_WEEKLY_GROWTH_CAP} 次，這次不擲成長骰。</p>
              : !rolled ? <GrowthRollReveal growth={growth} onRevealed={() => setRolled(true)} />
              : (
                <div role="status">
                  <p className={`font-serif font-black text-2xl ${grew ? "text-emerald-300" : "text-zinc-200"}`}>
                    {growth.skillName} {growth.old}{grew ? <> <ArrowRight size={20} className="inline align-[-2px]" /> {growth.new}</> : "，沒有變"}
                  </p>
                  <p className="text-sm text-zinc-300 mt-2">擲出 {growth.d100}，{grew ? "高於" : "沒有高於"} {growth.old}</p>
                </div>
              )}
          </div>
        )}
        {rolled && (
          <div className="mt-6 grid gap-3">
            <button type="button" onClick={onAgain} className="il-btn w-full">再派一次</button>
            {total >= PRAY_COST && <button type="button" onClick={onPray} className="il-line w-full">你有 {total} 點，去祈願</button>}
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** hideGrowth: while the result is open, do not give the growth roll away behind it. */
function History({ rows, cards, hideGrowth }: { rows: HistoryRow[]; cards: CharacterCard[]; hideGrowth?: boolean }) {
  if (rows.length === 0) return <div className="h-8" />;
  return (
    <section className="mt-9 mb-10">
      <h2 className="font-serif font-bold text-gold text-base mb-1">最近的任務</h2>
      <ul className="divide-y divide-surface-border">
        {rows.map((h, i) => {
          const o = h.outcome, grew = (o?.growth?.gain ?? 0) > 0 && !(hideGrowth && i === 0);
          return (
            <li key={h.id} className="py-3 flex items-center gap-3 text-sm">
              {o?.success ? <Check size={17} className="text-emerald-300 shrink-0" aria-label="成功" /> : <X size={17} className="text-zinc-400 shrink-0" aria-label="失敗" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-zinc-200">{cards.find((c) => c.id === h.card_id)?.name ?? "調查員"}，{missionByKey(h.mission_type)?.name ?? "任務"}</span>
                {grew && <span className="text-[13px] text-emerald-300 inline-flex items-center gap-1"><Sparkles size={12} />{o?.growth?.skillName} +1</span>}
              </span>
              <b className="text-gold tabular-nums">＋{o?.points ?? 0}</b>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
