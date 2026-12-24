"use client";
// 舊神祈願 — the altar picture and the full-screen ritual that plays on it.
//
// Nothing here decides anything: the server has already charged the points and
// picked the relic. The ritual only covers the wait, then shows what came back.

import { useEffect, useRef, type CSSProperties } from "react";
import { ItemMedallion, RARITY_ACCENT, RarityName } from "@/components/ItemCard";
import { PRAY_COST, effectText, itemFacts, type ItemDef } from "@/lib/game/items";

export const GOLD_BUTTON = "inline-flex items-center justify-center gap-2 rounded-lg bg-gold px-6 min-h-[48px] text-base font-semibold text-surface-dark transition-colors hover:bg-gold-light disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light";
export const LINE_BUTTON = "inline-flex items-center justify-center gap-2 rounded-lg border border-gold/50 bg-surface-dark/70 px-5 min-h-[48px] text-base font-semibold text-gold-light transition-colors hover:border-gold hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light";

const ALTAR_SRC = "/pray/altar.png";

/** The artwork plus the lights that sit on it. Size it with --scene-h. */
export function AltarScene({ children }: { children?: React.ReactNode }) {
  return (
    <div className="pray-scene" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={ALTAR_SRC} alt="" className="pray-art pray-base" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={ALTAR_SRC} alt="" className="pray-art pray-sigil" />
      <span className="pray-coals" />
      {children}
    </div>
  );
}

const SPARKS = Array.from({ length: 14 }, (_, i) => ({
  "--x0": `${((i * 37) % 120) - 60}px`,
  "--x1": `${((i * 53) % 220) - 110}px`,
  animationDelay: `${(i * 0.13).toFixed(2)}s`,
}) as CSSProperties);
const SMOKE = [0, 0.35, 0.7].map((delay, i) => ({ "--x1": `${[-60, 70, 0][i]}px`, animationDelay: `${delay}s` }) as CSSProperties);

export function PrayRitual({ open, item, canPrayAgain, onKeep, onGive, onAgain }: {
  open: boolean;
  /** null while the gods are still deciding. */
  item: ItemDef | null;
  canPrayAgain: boolean;
  onKeep: () => void;
  onGive: () => void;
  onAgain: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      dialog.close();
    };
  }, [open]);

  useEffect(() => { if (item) keepRef.current?.focus({ preventScroll: true }); }, [item]);

  const isTome = item?.effect.type === "mythos_spell";
  return (
    <dialog ref={ref} className="pray-ritual" aria-label="祈願"
      onCancel={(e) => { e.preventDefault(); if (item) onKeep(); }}
      // Browsers force a dialog shut on a second Esc; do not lose the answer to it.
      onClose={() => { if (!open || ref.current?.open) return; if (item) onKeep(); else ref.current?.showModal(); }}>
      {open && (
        <>
          <div className="pray-stage" data-phase={item ? "reveal" : "offering"}>
            <AltarScene>
              {!item && SMOKE.map((style, i) => <span key={`m${i}`} className="pray-smoke" style={style} />)}
              {!item && SPARKS.map((style, i) => <span key={`s${i}`} className="pray-spark" style={style} />)}
            </AltarScene>
          </div>
          <div aria-live="polite">
            {!item && <p className="sr-only">祈願中</p>}
            {item && (
              <div key={item.id} className="pray-answer" style={{ "--accent": RARITY_ACCENT[item.rarity] } as CSSProperties}>
                <div className="pray-relic">
                  <span className="pray-flash" />
                  <ItemMedallion item={item} size={152} />
                </div>
                <p className="mt-6 text-lg"><RarityName rarity={item.rarity} /></p>
                <h2 className="mt-1 font-serif text-[2.1rem] font-black leading-tight text-[#f3ead6] sm:text-5xl sm:leading-tight">{item.name}</h2>
                <p className="mt-3 max-w-md [text-wrap:balance] font-serif text-[17px] leading-relaxed text-zinc-300">{item.flavor}</p>
                <p className="mt-4 max-w-md [text-wrap:balance] text-base leading-relaxed text-gold-light">
                  {isTome && <span className="block">{itemFacts(item).effect}</span>}
                  {effectText(item)}
                </p>
                <div className="mt-7 flex w-full max-w-sm flex-col gap-3 sm:w-auto sm:max-w-none sm:flex-row">
                  <button ref={keepRef} type="button" onClick={onKeep} className={GOLD_BUTTON}>收下</button>
                  <button type="button" onClick={onGive} className={LINE_BUTTON}>{isTome ? "銘刻給調查員" : "交給調查員"}</button>
                  {canPrayAgain && <button type="button" onClick={onAgain} className={LINE_BUTTON}>再獻上 {PRAY_COST} 點</button>}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
