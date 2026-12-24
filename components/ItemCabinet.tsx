"use client";
// 祭品閣 — the shelf of relics, and the window that opens when you take one down.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { ItemFactsBlock, ItemGlyph, ItemMedallion, RARITY_ACCENT, RarityName } from "@/components/ItemCard";
import { GOLD_BUTTON, LINE_BUTTON } from "@/components/PrayAltar";
import { MYTHOS_ZH_BY_KEY } from "@/lib/game/mythos";
import { ITEM_POOL, effectText, itemById, type ItemDef, type ItemRarity } from "@/lib/game/items";

export interface CardLite { id: string; name: string; equipped_item: string | null; mythos_skills: string[] | null }

const RARITY_ORDER: ItemRarity[] = ["legendary", "epic", "rare", "common"];

const spellOf = (item: ItemDef) => (item.effect.type === "mythos_spell" ? item.effect.spell : null);

/** The investigator this item is with: bound for a tome, worn for the rest. */
export function holderOf(item: ItemDef, cards: CardLite[]): CardLite | null {
  const spell = spellOf(item);
  return cards.find((c) => (spell ? Array.isArray(c.mythos_skills) && c.mythos_skills.includes(spell) : c.equipped_item === item.id)) ?? null;
}

export function ItemCabinet({ owned, cards, newId, onOpen }: { owned: Set<string>; cards: CardLite[]; newId: string | null; onOpen: (item: ItemDef) => void }) {
  return (
    <div className="divide-y divide-surface-border border-y border-surface-border">
      {RARITY_ORDER.map((rarity) => {
        const items = ITEM_POOL.filter((i) => i.rarity === rarity);
        return (
          <section key={rarity} className="grid gap-x-8 gap-y-6 py-9 lg:grid-cols-[150px_1fr]">
            <h3 className="flex items-baseline gap-3 text-2xl lg:block">
              <RarityName rarity={rarity} />
              <span className="text-base tabular-nums text-zinc-400 lg:mt-1 lg:block">{items.filter((i) => owned.has(i.id)).length}／{items.length}</span>
            </h3>
            <ul className={`grid gap-y-8 sm:grid-cols-4 sm:gap-x-5 ${items.length === 3 ? "grid-cols-3 gap-x-3" : "grid-cols-2 gap-x-4"}`}
              style={{ "--accent": RARITY_ACCENT[rarity] } as CSSProperties}>
              {items.map((item) => {
                if (!owned.has(item.id)) return (
                  <li key={item.id}>
                    <span className="pray-alcove"><span aria-hidden="true" className="font-serif text-3xl text-zinc-700">？</span></span>
                    <p className="mt-3 text-center text-base text-zinc-400">還沒得到</p>
                  </li>
                );
                const holder = holderOf(item, cards);
                const spell = spellOf(item);
                return (
                  <li key={item.id}>
                    <button type="button" onClick={() => onOpen(item)} className="block w-full rounded-lg text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold-light">
                      <span className="pray-alcove" data-owned="true" data-new={item.id === newId}><ItemGlyph item={item} size={60} /></span>
                      <span className="mt-3 block font-serif text-lg font-bold leading-snug text-[#e4d8be]">{item.name}</span>
                      <span className="mt-1 block text-[15px] leading-snug text-zinc-400">{spell ? `禁咒「${MYTHOS_ZH_BY_KEY[spell] ?? spell}」` : effectText(item)}</span>
                      <span className={`mt-1 block text-[15px] leading-snug ${holder ? "text-gold" : "text-zinc-400"}`}>
                        {holder ? `${holder.name}${spell ? "已銘刻" : "帶著"}` : spell ? "還沒銘刻" : "還沒交給人"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** A plain window with a title bar; Esc, ✕ and a click outside all close it. */
export function Window({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.scrollTop = 0;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      dialog.close();
    };
  }, []);
  return (
    <dialog ref={ref} onClose={() => { if (!ref.current?.open) onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }} aria-label={title}
      className="m-auto max-h-[88dvh] w-[calc(100vw-2rem)] max-w-xl overflow-y-auto overscroll-contain rounded-2xl border border-gold/30 bg-surface p-0 text-zinc-200 backdrop:bg-black/75">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-surface-border bg-surface py-3 pl-5 pr-3 sm:pl-7">
        <h2 className="font-serif text-2xl font-black text-gold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="關閉"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-zinc-300 hover:bg-surface-hover hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold-light">
          <X size={22} strokeWidth={2} />
        </button>
      </div>
      <div className="px-5 py-6 sm:px-7">{children}</div>
    </dialog>
  );
}

export function ItemWindow({ item, cards, working, error, onClose, onEquip, onBind }: {
  item: ItemDef; cards: CardLite[]; working: boolean; error: string | null;
  onClose: () => void;
  onEquip: (itemId: string, cardId: string | null) => void;
  onBind: (itemId: string, cardId: string) => void;
}) {
  const [asking, setAsking] = useState<CardLite | null>(null);
  const spell = spellOf(item);
  const spellZh = spell ? MYTHOS_ZH_BY_KEY[spell] ?? spell : "";
  const holder = holderOf(item, cards);

  return (
    <Window title={item.name} onClose={onClose}>
      <div className="flex items-center gap-5">
        <ItemMedallion item={item} size={92} />
        <div className="min-w-0">
          <p className="text-base"><RarityName rarity={item.rarity} />{spell && <span className="text-zinc-300">，禁咒「{spellZh}」</span>}</p>
          <p className="mt-1 font-serif text-base leading-relaxed text-zinc-300">{item.flavor}</p>
        </div>
      </div>
      <div className="mt-6"><ItemFactsBlock item={item} /></div>

      <div className="mt-7 border-t border-surface-border pt-6">
        <h3 className="font-serif text-xl font-black text-gold-light">{spell ? "銘刻給誰" : "交給誰"}</h3>
        {error && <p role="alert" className="mt-3 text-base text-red-300">{error}</p>}
        {spell && holder ? (
          <p className="mt-2 text-base leading-relaxed text-zinc-300">已經銘刻在{holder.name}身上，不能更改。</p>
        ) : cards.length === 0 ? (
          <p className="mt-2 text-base leading-relaxed text-zinc-300">
            你還沒有調查員。<Link href="/characters" className="text-gold-light underline underline-offset-4">去抽一張</Link>
          </p>
        ) : asking ? (
          // Binding can never be undone, and a room copies the card when the
          // investigator is picked — both have to be read before the yes.
          <div className="mt-3 rounded-xl border border-gold/50 bg-surface-dark p-5">
            <p className="text-lg text-[#e4d8be]">把「{spellZh}」銘刻給{asking.name}？</p>
            <p className="mt-2 text-base leading-relaxed text-zinc-300">銘刻後不能更改，也不能轉給別人，就算在故事裡死了也會留在卡上。下一場冒險才開始生效，正在玩的房間用不到。</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="button" disabled={working} onClick={() => onBind(item.id, asking.id)} className={GOLD_BUTTON}>{working ? "銘刻中..." : "確定銘刻"}</button>
              <button type="button" disabled={working} onClick={() => setAsking(null)} className={LINE_BUTTON}>先不要</button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-2 text-base leading-relaxed text-zinc-300">
              {spell ? "只能選一名調查員，選了就不能更改。" : "每名調查員只能帶一件，隨時可以更換。只在幕間任務有作用。"}
            </p>
            <ul className="mt-4 space-y-2">
              {cards.map((c) => {
                const here = holder?.id === c.id;
                const other = !spell && !here && c.equipped_item ? itemById(c.equipped_item)?.name : null;
                return (
                  <li key={c.id} className={`flex items-center gap-4 rounded-lg border bg-surface-dark py-2 pl-4 pr-2 ${here ? "border-gold/60" : "border-surface-border"}`}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base text-zinc-100">{c.name}</span>
                      {here && <span className="block text-sm text-gold">帶著這件</span>}
                      {other && <span className="block text-sm text-zinc-400">會換下{other}</span>}
                    </span>
                    <button type="button" disabled={working} onClick={() => (spell ? setAsking(c) : onEquip(item.id, here ? null : c.id))}
                      aria-label={spell ? `銘刻給${c.name}` : here ? `從${c.name}身上取下` : `交給${c.name}`} className={LINE_BUTTON}>
                      {spell ? "銘刻" : here ? "取下" : "交給"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Window>
  );
}
