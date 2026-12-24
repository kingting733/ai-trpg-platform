"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, CircleHelp, KeyRound, X } from "lucide-react";
import { JoinRoomModal } from "@/components/JoinRoomModal";
import { useCreateRoom } from "@/components/useCreateRoom";
import { OCCUPATIONS } from "@/lib/cards/occupations";
import { SKILL_ZH_BY_KEY } from "@/lib/game/skills";

export interface HomeScenario {
  id: string;
  title: string;
  genre: string;
  description: string | null;
  max_players: number;
  difficulty: string | null;
  estimated_play_time: number | null;
  cover_image_url: string | null;
  today: boolean;
}

const DIFFICULTY: Record<string, string> = { Story: "故事", Normal: "普通", Hard: "困難", Nightmare: "噩夢" };
const GENRE: Record<string, string> = {
  Fantasy: "奇幻", Cyberpunk: "賽博龐克", Horror: "恐怖", "Sci-Fi": "科幻", Mystery: "懸疑", Historical: "歷史", Other: "其他",
};
const OCCUPATION_ART: Record<string, string> = {
  "記者": "reporter", "警探": "detective", "大學生": "student", "醫生": "doctor", "黑幫成員": "gangster", "風水師": "fengshui",
  "退役軍人": "veteran", "YouTuber": "youtuber", "前邪教成員": "cultist", "賭徒": "gambler", "走私司機": "smuggler",
};

/** Only our own uploads may be resized; an imported story can point anywhere. */
const COVER_STORAGE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/scenario-covers/`;

/** Below this many scenarios you can see them all, so filters only add noise. */
const FILTERS_FROM = 7;

const GOLD_BUTTON = "inline-flex items-center justify-center gap-2 rounded-lg bg-gold px-5 min-h-[48px] font-semibold text-surface-dark transition-colors hover:bg-gold-light disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light";
const LINE_BUTTON = "inline-flex items-center justify-center gap-2 rounded-lg border border-gold/50 bg-surface-dark/70 px-5 min-h-[48px] font-semibold text-gold-light transition-colors hover:border-gold hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light";
const SECTION_TITLE = "font-serif font-black text-gold text-3xl sm:text-4xl leading-tight";
/** Stretches a section past the page container to both screen edges. */
const FULL_BLEED = "relative left-1/2 w-screen -translate-x-1/2";

function playTime(minutes: number | null): string {
  if (!minutes) return "";
  return minutes >= 60 ? `約 ${Math.round((minutes / 60) * 10) / 10} 小時` : `約 ${minutes} 分鐘`;
}

function Hero({ onJoin, onHelp }: { onJoin: () => void; onHelp: () => void }) {
  return (
    <section className={`${FULL_BLEED} -mt-8 overflow-hidden border-b border-surface-border`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/home-hero.webp" alt="" {...{ fetchpriority: "high" }} className="absolute inset-x-0 top-0 h-[370px] w-full object-cover object-[92%_50%] sm:h-full sm:object-[60%_45%]" />
      <div className="absolute inset-0 bg-gradient-to-t from-surface-dark from-35% via-surface-dark/60 via-50% to-transparent sm:from-0% sm:bg-gradient-to-r sm:from-surface-dark/85 sm:via-surface-dark/45 sm:to-transparent" />
      <div className="relative mx-auto flex min-h-[590px] max-w-6xl flex-col justify-end px-4 pb-10 pt-40 sm:min-h-[min(620px,72vh)] sm:justify-center sm:py-16">
        <h1 className="font-serif font-black text-gold leading-[1.12] text-[2.6rem] sm:text-6xl sm:leading-[1.12] lg:text-7xl lg:leading-[1.12]">
          <span className="block">AI 當主持人的</span>
          <span className="block">恐怖跑團</span>
        </h1>
        <p className="mt-5 max-w-md text-[17px] leading-relaxed text-zinc-200">
          打字說出調查員要做什麼，系統擲骰，AI 接著把故事說下去。一個人能玩，最多六個人一起。
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          <a href="#scenarios" className={GOLD_BUTTON}>選劇本開始</a>
          <button type="button" onClick={onJoin} className={LINE_BUTTON}>
            <KeyRound size={17} strokeWidth={2} /> 用房間代碼加入
          </button>
          <button type="button" onClick={onHelp} className={LINE_BUTTON}>
            <CircleHelp size={17} strokeWidth={2} /> 怎麼玩
          </button>
        </div>
      </div>
    </section>
  );
}

function Cover({ s, wide }: { s: HomeScenario; wide: boolean }) {
  const [broken, setBroken] = useState(false);
  const hasCover = !!s.cover_image_url && !broken;
  // Four characters fit one column at these sizes; longer titles wrap evenly.
  const size = s.title.length > 12 ? "text-2xl" : s.title.length > 4 ? "text-[1.75rem]" : wide ? "text-[2rem] sm:text-[2.6rem]" : "text-[2rem]";
  return (
    <div className="relative aspect-[16/10] overflow-hidden bg-surface-dark">
      <Image
        src={hasCover ? s.cover_image_url! : "/home-hero.webp"}
        alt=""
        fill
        unoptimized={hasCover && !s.cover_image_url!.startsWith(COVER_STORAGE)}
        sizes={wide ? "(min-width: 768px) 560px, 100vw" : "(min-width: 1024px) 370px, (min-width: 768px) 560px, 100vw"}
        onError={() => setBroken(true)}
        className={`absolute inset-0 h-full w-full object-cover transition-transform duration-500 motion-safe:group-hover:scale-[1.03] ${hasCover ? "brightness-125" : "object-left"}`}
      />
      <div className="absolute inset-0 bg-gradient-to-t from-surface-card via-surface-card/10 to-transparent" />
      {s.today && (
        <span className="absolute left-4 top-4 rounded bg-gold px-2.5 py-1 text-sm font-semibold text-surface-dark">今日劇本</span>
      )}
      {hasCover ? (
        <h3 className="absolute inset-x-5 bottom-3 font-serif text-[1.75rem] font-black leading-tight text-[#f3ead6] [text-shadow:0_2px_14px_#0c0a07]">{s.title}</h3>
      ) : (
        // No artwork: the title itself becomes the picture, set like a book spine.
        <h3 className={`absolute inset-y-5 right-7 overflow-hidden font-serif font-black leading-tight tracking-[0.12em] text-gold-light [text-wrap:balance] [writing-mode:vertical-rl] [text-shadow:0_2px_18px_#0c0a07] ${size}`}>
          {s.title}
        </h3>
      )}
    </div>
  );
}

function ScenarioCard({ s, wide, onCreate, creatingId }: { s: HomeScenario; wide: boolean; onCreate: (id: string) => void; creatingId: string | null }) {
  const facts = [GENRE[s.genre] ?? s.genre, s.difficulty && (DIFFICULTY[s.difficulty] ?? s.difficulty), `最多 ${s.max_players} 人`, playTime(s.estimated_play_time)].filter(Boolean);
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-surface-border bg-surface-card transition-colors hover:border-gold/50">
      <Link href={`/scenarios/${s.id}`} className="group flex flex-1 flex-col focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-light">
        <Cover s={s} wide={wide} />
        <div className="flex-1 px-5 pt-3">
          <p className="text-[15px] text-gold">{facts.join("，")}</p>
          {s.description && <p className="mt-2 line-clamp-3 text-base leading-relaxed text-zinc-300">{s.description}</p>}
        </div>
      </Link>
      <div className="flex items-center gap-3 p-5">
        <button type="button" onClick={() => onCreate(s.id)} disabled={creatingId !== null} aria-label={`用《${s.title}》建立房間`} className={`${GOLD_BUTTON} flex-1`}>
          {creatingId === s.id ? "建立中..." : "建立房間"}
        </button>
        <Link href={`/scenarios/${s.id}`} aria-label={`看《${s.title}》的簡介`} className={LINE_BUTTON}>看簡介</Link>
      </div>
    </article>
  );
}

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
      className="min-h-[44px] rounded-lg border border-surface-border bg-surface-card px-3 text-base text-zinc-200 hover:border-gold/50 focus:border-gold focus:outline-none">
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

function Library({ scenarios }: { scenarios: HomeScenario[] | null }) {
  const { createRoom, creatingId, error } = useCreateRoom();
  const [genre, setGenre] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [players, setPlayers] = useState("");
  const [duration, setDuration] = useState("");

  const all = useMemo(() => scenarios ?? [], [scenarios]);
  const genres = useMemo(() => Array.from(new Set(all.map((s) => s.genre))), [all]);
  const shown = all.filter((s) => {
    const minutes = s.estimated_play_time ?? 0;
    return (!genre || s.genre === genre)
      && (!difficulty || s.difficulty === difficulty)
      && (!players || s.max_players >= Number(players))
      && (!duration || (duration === "long" ? minutes > 120 : minutes > 0 && minutes <= Number(duration)));
  });
  // Two or four cards fill rows of two; anything else reads better in threes.
  const wide = [1, 2, 4].includes(shown.length);
  const columns = shown.length === 1 ? "max-w-2xl" : wide ? "md:grid-cols-2" : "md:grid-cols-2 lg:grid-cols-3";

  return (
    <section id="scenarios" className="scroll-mt-20 py-12 sm:py-16">
      <h2 className={SECTION_TITLE}>選一個劇本</h2>
      <p className="mt-2 text-base text-zinc-300">建立房間後會有一組代碼，傳給朋友就能一起玩。</p>

      {all.length >= FILTERS_FROM && (
        <div className="mt-6 flex flex-wrap gap-2.5">
          {genres.length > 1 && <Pick label="所有類型" value={genre} onChange={setGenre} options={genres.map((g) => [g, GENRE[g] ?? g])} />}
          <Pick label="所有難度" value={difficulty} onChange={setDifficulty} options={Object.entries(DIFFICULTY)} />
          <Pick label="所有人數" value={players} onChange={setPlayers} options={[["2", "2 人能玩"], ["4", "4 人能玩"], ["6", "6 人能玩"]]} />
          <Pick label="所有時長" value={duration} onChange={setDuration} options={[["60", "1 小時內"], ["120", "2 小時內"], ["long", "2 小時以上"]]} />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-6 rounded-lg border border-red-800 bg-red-950/40 px-4 py-3 text-base text-red-300">{error}</p>
      )}

      {shown.length > 0 ? (
        <div className={`mt-7 grid grid-cols-1 gap-6 ${columns}`}>
          {shown.map((s) => <ScenarioCard key={s.id} s={s} wide={wide} onCreate={createRoom} creatingId={creatingId} />)}
        </div>
      ) : (
        <p className="mt-7 rounded-xl border border-surface-border bg-surface-card px-6 py-12 text-center text-base text-zinc-300">
          {scenarios === null ? "劇本載入失敗，請重新整理頁面。" : all.length === 0 ? "目前還沒有劇本。" : "沒有符合條件的劇本，換個條件試試。"}
        </p>
      )}
    </section>
  );
}

/** The tutorial. It stays out of the page until a player asks for it. */
function HowToPlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    dialog.scrollTop = 0;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      dialog.close();
    };
  }, [open]);

  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} aria-labelledby="how-to-play"
      className="m-auto max-h-[88dvh] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-2xl border border-gold/30 bg-surface p-0 text-zinc-200 backdrop:bg-black/75">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-surface-border bg-surface py-3 pl-5 pr-3 sm:pl-7">
        <h2 id="how-to-play" className="font-serif text-2xl font-black text-gold">怎麼玩</h2>
        <button type="button" onClick={onClose} aria-label="關閉"
          className="grid h-11 w-11 place-items-center rounded-lg text-zinc-300 hover:bg-surface-hover hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold-light">
          <X size={22} strokeWidth={2} />
        </button>
      </div>
      <div className="px-5 py-6 sm:px-7">
        <h3 className="font-serif text-xl font-black text-gold-light">打字行動，擲骰決定成敗</h3>
        <p className="mt-2 text-base leading-relaxed text-zinc-300">
          想做什麼就直接打字，沒頭緒時也可以點建議的行動。有風險的事要擲骰，成敗看調查員的技能，AI 再照結果寫下去。
        </p>
        <div className="mt-5 grid gap-4 rounded-xl border border-surface-border bg-surface-dark p-4 sm:p-6">
          <div className="max-w-[88%] justify-self-end rounded-xl rounded-br-sm bg-gold px-4 py-2.5 text-base leading-relaxed text-surface-dark">
            我蹲下來，看信箱底下塞了什麼。
          </div>
          <div className="flex items-center gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center bg-gold-light text-xl font-bold tabular-nums text-surface-dark [clip-path:polygon(50%_0,96%_27%,96%_73%,50%_100%,4%_73%,4%_27%)]">23</span>
            <p className="text-base text-zinc-300"><b className="block text-lg text-gold-light">偵查成功</b>擲出 23，要 45 以下</p>
          </div>
          <div className="space-y-2 font-serif text-[17px] font-semibold leading-loose text-[#e4d8be]">
            <p>你摸到一張門卡。背面貼著膠帶，寫了你的名字。</p>
            <p>卡還是暖的。</p>
          </div>
          <p className="text-sm text-zinc-400">玩法示範，不是劇本內容。</p>
        </div>

        <h3 className="mt-9 font-serif text-xl font-black text-gold-light">抽一張調查員卡</h3>
        <p className="mt-2 text-base leading-relaxed text-zinc-300">每張卡會隨機抽到一個職業，有兩項技能一開始就比別人強。</p>
        <ul className="mt-5 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4">
          {OCCUPATIONS.map((o) => (
            <li key={o.name} className="text-center">
              <Image src={`/${OCCUPATION_ART[o.name]}.webp`} alt="" width={224} height={214} sizes="112px" className="mx-auto aspect-[17/16] w-full max-w-[104px] object-contain" />
              <p className="mt-2 font-serif text-base font-bold leading-snug text-gold-light">{o.name}</p>
              {o.buffs.map((b) => <p key={b} className="text-sm leading-relaxed text-zinc-400">{SKILL_ZH_BY_KEY[b] ?? b}</p>)}
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}

export function HomePage({ scenarios }: { scenarios: HomeScenario[] | null }) {
  const [joinOpen, setJoinOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const closeJoin = useCallback(() => setJoinOpen(false), []);
  return (
    <div>
      <Hero onJoin={() => setJoinOpen(true)} onHelp={() => setHelpOpen(true)} />
      <Library scenarios={scenarios} />
      <section className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5 border-t border-surface-border py-10">
        <div>
          <h2 className="font-serif text-2xl font-black text-gold">有自己的故事？</h2>
          <p className="mt-1.5 text-base text-zinc-300">寫成劇本，送出審核，通過後大家都能玩。</p>
        </div>
        <Link href="/scenarios/new" className={LINE_BUTTON}>寫一個劇本 <ArrowRight size={17} strokeWidth={2} /></Link>
      </section>
      <JoinRoomModal open={joinOpen} onClose={closeJoin} />
      <HowToPlay open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}
