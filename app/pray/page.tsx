"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleHelp } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { RarityName, itemArtSrc } from "@/components/ItemCard";
import { ItemCabinet, ItemWindow, Window, type CardLite } from "@/components/ItemCabinet";
import { AltarScene, GOLD_BUTTON, LINE_BUTTON, PrayRitual } from "@/components/PrayAltar";
import { ITEM_POOL, PRAY_COST, RARITY_PERCENT, itemById, type ItemDef, type ItemRarity } from "@/lib/game/items";

/** The ritual never answers faster than this, so the smoke has time to rise. */
const RITUAL_MS = 2000;

const RARITY_USE: Record<ItemRarity, string> = {
  common: "讓一種幕間任務更容易成功",
  rare: "幕間任務的加成比殘物好",
  epic: "書頁，可以把一種禁咒永久銘刻給一名調查員",
  legendary: "所有幕間任務都用得上",
};

export default function PrayPage() {
  const router = useRouter();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [points, setPoints] = useState(0);
  const [owned, setOwned] = useState<Set<string>>(new Set());
  const [cards, setCards] = useState<CardLite[]>([]);
  const [ritual, setRitual] = useState(false);
  const [answer, setAnswer] = useState<ItemDef | null>(null);
  const [newId, setNewId] = useState<string | null>(null);
  const [opened, setOpened] = useState<ItemDef | null>(null);
  const [rules, setRules] = useState(false);
  const [working, setWorking] = useState(false);
  // State updates a beat late, so two clicks in one tick would both be charged.
  const busy = useRef(false);
  const [prayError, setPrayError] = useState<string | null>(null);
  const [itemError, setItemError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push("/login"); return; }
    const [u, items, cardRows] = await Promise.all([
      supabase.from("users").select("points").eq("id", user.id).single(),
      supabase.from("user_items").select("item_id").eq("user_id", user.id),
      supabase.from("character_cards").select("id,name,equipped_item,mythos_skills").eq("user_id", user.id).order("created_at", { ascending: false }),
    ]);
    const failed = u.error ?? items.error ?? cardRows.error;
    if (failed) {
      // Showing zero points and an empty shelf here would look like lost items.
      console.error("[pray] load failed:", failed.message);
      setLoadFailed(true);
      return;
    }
    setPoints(u.data?.points ?? 0);
    setOwned(new Set((items.data ?? []).map((r: any) => r.item_id as string)));
    setCards((cardRows.data as CardLite[]) ?? []);
    setLoadFailed(false);
    setLoaded(true);
  }, [router]);
  useEffect(() => { load(); }, [load]);

  const left = ITEM_POOL.length - owned.size;
  const allOwned = left <= 0;
  const prayersLeft = Math.min(Math.floor(points / PRAY_COST), left);

  async function pray() {
    if (busy.current || !loaded || prayersLeft < 1) return;
    busy.current = true; setWorking(true); setPrayError(null); setAnswer(null); setRitual(true);
    const started = Date.now();
    try {
      const res = await fetch("/api/pray", { method: "POST" });
      const data = await res.json();
      const item = res.ok ? itemById(data.item?.id) : null;
      // Fetch the painting while the smoke rises, so the relic never pops in late.
      if (item) new Image().src = itemArtSrc(item.id);
      await new Promise((r) => setTimeout(r, Math.max(0, RITUAL_MS - (Date.now() - started))));
      if (item) {
        setAnswer(item);
        setNewId(item.id);
        setOwned((prev) => new Set(prev).add(item.id));
        setPoints(data.pointsLeft);
      } else {
        // A 5xx carries the raw database message, which is no use to a player.
        setPrayError(res.status < 500 && data.error ? data.error : "祈願沒有完成，請再試一次。");
        setRitual(false);
        await load();
      }
    } catch (err) {
      // The server may have finished before the line dropped: show the real state.
      console.error("[pray] request failed:", err);
      setPrayError("連線中斷了。點數和祭品已經重新整理，沒有多出祭品的話就再試一次。");
      setRitual(false);
      await load();
    }
    busy.current = false; setWorking(false);
  }

  async function change(url: string, body: object, fallback: string) {
    if (busy.current) return;
    busy.current = true; setWorking(true); setItemError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) {
        const { error } = await res.json();
        setItemError(res.status < 500 && error ? error : fallback);
      }
      await load();
    } catch (err) {
      console.error(`[pray] ${url} failed:`, err);
      setItemError("連線中斷了，請再試一次。");
    }
    busy.current = false; setWorking(false);
  }

  function open(item: ItemDef) { setItemError(null); setOpened(item); }

  return (
    <div className="pb-16">
      <section className="relative left-1/2 -mt-8 w-screen -translate-x-1/2 overflow-hidden bg-[#050402]"
        style={{ "--scene-h": "clamp(520px, 84vh, 780px)", "--scene-cx": "52.6%", "--scene-top": "calc(var(--scene-h) * -0.1)" } as React.CSSProperties}>
        <AltarScene />
        <div className="absolute inset-x-0 bottom-0 h-[62%] bg-gradient-to-t from-surface-dark from-45% to-transparent" />
        <div className="relative mx-auto flex max-w-xl flex-col items-center px-4 pb-14 text-center" style={{ paddingTop: "calc(var(--scene-h) * 0.57)" }}>
          <h1 className="font-serif text-[2.6rem] font-black leading-tight text-gold sm:text-6xl sm:leading-tight">舊神祈願</h1>
          <p className="mt-3 text-[17px] leading-relaxed text-zinc-200 [text-wrap:balance]">獻上調查點，從煙霧裡換回一件你還沒有的祭品。</p>
          {loadFailed ? (
            <div role="alert" className="mt-6">
              <p className="text-base text-zinc-200">讀不到你的點數和祭品，它們沒有不見。</p>
              <button type="button" onClick={() => load()} className={`${LINE_BUTTON} mt-3`}>重新載入</button>
            </div>
          ) : (
            <>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button type="button" onClick={pray} disabled={working || !loaded || prayersLeft < 1} className={GOLD_BUTTON}>
                  {loaded && allOwned ? "祭品已經收齊" : `獻上 ${PRAY_COST} 點祈願`}
                </button>
                <button type="button" onClick={() => setRules(true)} className={LINE_BUTTON}>
                  <CircleHelp size={17} strokeWidth={2} /> 機率和規則
                </button>
              </div>
              <p className="mt-4 min-h-[1.75rem] text-base text-zinc-300">
                {loaded && <>你有 <b className="text-lg tabular-nums text-gold-light">{points}</b> 點
                  {allOwned ? "。" : prayersLeft > 0 ? `，可以祈願 ${prayersLeft} 次。` : <>，還差 {PRAY_COST - points} 點。<Link href="/interlude" className="text-gold-light underline underline-offset-4">去幕間賺點數</Link></>}
                </>}
              </p>
              {prayError && <p role="alert" className="mt-2 text-base text-red-300">{prayError}</p>}
            </>
          )}
        </div>
      </section>

      {loaded && (
        <section className="mx-auto max-w-5xl pt-10">
          <h2 className="font-serif text-3xl font-black leading-tight text-gold sm:text-4xl">祭品閣</h2>
          <p className="mb-10 mt-2 text-base text-zinc-300">
            {owned.size === 0 ? "架上還是空的，祈願得到的祭品會放在這裡。" : `收了 ${owned.size} 件，共 ${ITEM_POOL.length} 件。點開祭品，把它交給調查員。`}
          </p>
          <ItemCabinet owned={owned} cards={cards} newId={ritual ? null : newId} onOpen={open} />
        </section>
      )}

      <PrayRitual open={ritual} item={answer} canPrayAgain={prayersLeft > 0}
        onKeep={() => setRitual(false)}
        onGive={() => { setRitual(false); if (answer) open(answer); }}
        onAgain={pray} />

      {opened && (
        <ItemWindow item={opened} cards={cards} working={working} error={itemError} onClose={() => setOpened(null)}
          onEquip={(itemId, cardId) => change("/api/items/equip", { itemId, cardId }, "沒有交成功，請再試一次。")}
          onBind={(itemId, cardId) => change("/api/mythos/bind", { itemId, cardId }, "銘刻失敗，請再試一次。")} />
      )}

      {rules && (
        <Window title="機率和規則" onClose={() => setRules(false)}>
          <p className="text-base leading-relaxed text-zinc-300">每次 {PRAY_COST} 點，一定會得到一件你還沒有的祭品，不會重複。</p>
          <dl className="mt-5 divide-y divide-surface-border border-y border-surface-border">
            {(Object.keys(RARITY_PERCENT) as ItemRarity[]).map((r) => (
              <div key={r} className="grid grid-cols-[1fr_auto] gap-x-4 py-3">
                <dt className="text-lg"><RarityName rarity={r} /></dt>
                <dd className="text-lg font-semibold tabular-nums text-zinc-100">{RARITY_PERCENT[r]}%</dd>
                <dd className="col-span-2 text-[15px] leading-relaxed text-zinc-400">{RARITY_USE[r]}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-5 text-base leading-relaxed text-zinc-300">抽中的那一級如果已經收齊，會改給其他等級的祭品。</p>
          <p className="mt-3 text-base leading-relaxed text-zinc-300">
            點數從<Link href="/interlude" className="text-gold-light underline underline-offset-4">幕間任務</Link>來，派調查員出去就能賺。
          </p>
        </Window>
      )}
    </div>
  );
}
