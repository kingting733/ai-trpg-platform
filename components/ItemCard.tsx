"use client";

import {
  BellOff, BookOpenText, BookUser, Brain, CassetteTape, Compass, DoorClosed, FileSignature, Flame, Flashlight,
  IdCard, Lasso, Newspaper, Package, Skull, Tag, Worm, type LucideIcon,
} from "lucide-react";
import { RARITY_ZH, itemFacts, type ItemDef, type ItemRarity } from "@/lib/game/items";

// How a 祭品 looks, wherever it appears: its own drawing, its rarity light, and
// its facts. One accent color per rarity drives everything else.

export const RARITY_ACCENT: Record<ItemRarity, string> = {
  common: "#a1a1aa",
  rare: "#7dd3fc",
  epic: "#c4b5fd",
  legendary: "#c9a96e",
};

const GLYPH: Record<string, LucideIcon> = {
  old_flashlight: Flashlight,
  yellowed_clipping: Newspaper,
  red_string_half: Lasso,
  old_cassette: CassetteTape,
  black_thread_compass: Compass,
  moldy_roster: BookUser,
  night_shift_pass: IdCard,
  cracked_bell: BellOff,
  tome_necronomicon: BookOpenText,
  tome_de_vermis: Worm,
  tome_nameless_cults: Skull,
  floor14_nameplate: Tag,
  nameless_contract: FileSignature,
  old_god_seal: DoorClosed,
};

export function ItemGlyph({ item, size }: { item: ItemDef; size: number }) {
  const Icon = GLYPH[item.id] ?? Package;
  const accent = RARITY_ACCENT[item.rarity];
  return <Icon size={size} strokeWidth={1.1} aria-hidden="true" style={{ color: accent, filter: `drop-shadow(0 0 ${size / 5}px ${accent}66)` }} />;
}

/** The relic in its ring — the detail window and the ritual share it. */
export function ItemMedallion({ item, size }: { item: ItemDef; size: number }) {
  const accent = RARITY_ACCENT[item.rarity];
  return (
    <span className="grid shrink-0 place-items-center rounded-full"
      style={{ width: size, height: size, border: `1px solid ${accent}88`, background: `radial-gradient(circle at 50% 60%, ${accent}2e, transparent 72%), #0c0a07`, boxShadow: `0 0 ${size / 3}px ${accent}2e` }}>
      <ItemGlyph item={item} size={Math.round(size * 0.48)} />
    </span>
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
