"use client";

import { useState } from "react";
import { Brain, Flame, Package } from "lucide-react";
import { RARITY_ZH, itemFacts, type ItemDef, type ItemRarity } from "@/lib/game/items";

// How a 祭品 looks, wherever it appears: its own drawing, its rarity light, and
// its facts. One accent color per rarity drives everything else.

export const RARITY_ACCENT: Record<ItemRarity, string> = {
  common: "#a1a1aa",
  rare: "#7dd3fc",
  epic: "#c4b5fd",
  legendary: "#c9a96e",
};

/** Cut-out paintings, one per item, named by item id. */
export const itemArtSrc = (id: string) => `/pray/items/${id}.webp`;

/** The painting of an item. A new item without one gets a plain package. */
export function ItemArt({ item, size, eager }: { item: ItemDef; size: number; eager?: boolean }) {
  const [missing, setMissing] = useState(false);
  const accent = RARITY_ACCENT[item.rarity];
  const glow = { filter: `${size < 200 ? "brightness(1.3) " : ""}drop-shadow(0 0 ${Math.round(size / 9)}px ${accent}55)` };
  if (missing) return <Package size={size * 0.55} strokeWidth={1.1} aria-hidden="true" style={{ color: accent, ...glow }} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={itemArtSrc(item.id)} alt="" width={size} height={size} loading={eager ? "eager" : "lazy"} onError={() => setMissing(true)} style={glow} />
  );
}

/** Everything the rules say about an owned item. */
export function ItemFactsBlock({ item }: { item: ItemDef }) {
  const facts = itemFacts(item);
  return (
    <div>
      <p className="text-lg leading-relaxed text-[#e4d8be]">{facts.effect}</p>
      {facts.cost && (
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-base text-zinc-300">
          <span>每次施展消耗</span>
          <span className="inline-flex items-center gap-1.5"><Brain size={17} strokeWidth={1.8} className="text-gold" /> {facts.cost.san} 理智</span>
          <span className="inline-flex items-center gap-1.5"><Flame size={17} strokeWidth={1.8} className="text-gold" /> {facts.cost.mp} 魔力</span>
          {facts.targeting && <span>{facts.targeting}</span>}
        </p>
      )}
      {facts.lines.length > 0 && (
        <ul className="mt-3 space-y-1.5 text-[15px] leading-relaxed text-zinc-400">
          {facts.lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
    </div>
  );
}

export function RarityName({ rarity }: { rarity: ItemRarity }) {
  return <span className="font-serif font-bold" style={{ color: RARITY_ACCENT[rarity] }}>{RARITY_ZH[rarity]}</span>;
}
