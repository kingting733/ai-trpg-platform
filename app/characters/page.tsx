"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/client";
import { CardRollReveal, RevealCard } from "@/components/CardRollReveal";
import { CardDetail, CardFace, RARITY, type CharacterCard as BaseCard } from "@/components/InvestigatorCard";
import { Wardrobe } from "@/components/Wardrobe";
import { cleanLook, type Look } from "@/lib/game/look";
import { Dices } from "lucide-react";

type CharacterCard = BaseCard & { roll_details: RevealCard["roll_details"] };

const DAILY_LIMIT = 3;

/** The daily draw resets at UTC midnight; say when that is on THIS clock. */
function nextDrawTime() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
    .toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function isSameUtcDay(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  return d.getUTCFullYear() === now.getUTCFullYear()
    && d.getUTCMonth() === now.getUTCMonth()
    && d.getUTCDate() === now.getUTCDate();
}

export default function CharactersPage() {
  const router = useRouter();
  const [cards, setCards] = useState<CharacterCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Cards drawn during this visit, tagged 「新」 on the grid. */
  const [freshIds, setFreshIds] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  /** The card whose 造型 is being changed. */
  const [dressId, setDressId] = useState<string | null>(null);
  const [sort, setSort] = useState<"new" | "rare">("new");
  const [rolling, setRolling] = useState<CharacterCard | null>(null);
  const [scenarioTitles, setScenarioTitles] = useState<Record<string, string>>({});

  async function loadCards() {
    const supabase = createClient();
    const user = await currentUser(supabase);
    if (!user) { router.push("/login"); return; }
    const { data } = await supabase
      .from("character_cards")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    const list = (data as CharacterCard[]) ?? [];
    setCards(list);
    setLoading(false);

    // Resolve titles for every cleared scenario referenced across the collection.
    const ids = Array.from(new Set(list.flatMap((c) => c.cleared_scenarios ?? [])));
    if (ids.length > 0) {
      const { data: scen } = await supabase
        .from("scenarios")
        .select("id, title")
        .in("id", ids);
      const map: Record<string, string> = {};
      for (const s of scen ?? []) map[s.id] = s.title;
      setScenarioTitles(map);
    }
  }

  useEffect(() => {
    // Backstop for the starter investigator: the grant normally happens at
    // sign-up/sign-in, but this is the page a player checks when their roster
    // looks empty, so claim it here too. The server call is atomic and
    // idempotent — it no-ops for any account that already has one — and we
    // only reload when a card was actually created.
    (async () => {
      await loadCards();
      try {
        const res = await fetch("/api/characters/starter", { method: "POST" });
        const j = await res.json().catch(() => null);
        if (j?.granted) await loadCards();
      } catch {
        // Offline / transient — the next visit or sign-in retries.
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const todayCount = cards.filter((c) => isSameUtcDay(c.created_at)).length;
  const openedToday = todayCount >= DAILY_LIMIT;

  async function openCard() {
    setOpening(true);
    setError(null);
    try {
      const res = await fetch("/api/characters/open", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "現在抽不了卡，請稍後再試。");
      } else {
        // Show the step-by-step dice reveal first; card is persisted server-side already.
        setRolling(data.card as CharacterCard);
      }
    } catch {
      setError("網路錯誤，請再試一次。");
    }
    setOpening(false);
  }

  async function finishReveal() {
    const card = rolling;
    setRolling(null);
    // A new investigator gets dressed right away; closing the 換裝間 skips it.
    if (card) { setFreshIds((ids) => [...ids, card.id]); setSort("new"); setDressId(card.id); }
    await loadCards();
    // The drawn card is already persisted (the open API returned it). Make sure
    // it is in the list even if the reload above came back without it —
    // playtest saw 「抽取調查員 (0/3)」 and the old total until a manual refresh.
    if (card) {
      const drawn = { ...card, created_at: card.created_at ?? new Date().toISOString() };
      setCards((prev) => (prev.some((c) => c.id === drawn.id) ? prev : [drawn, ...prev]));
    }
  }

  const shown = useMemo(
    () => sort === "new"
      ? cards
      : [...cards].sort((a, b) => (RARITY[b.rarity]?.stars ?? 0) - (RARITY[a.rarity]?.stars ?? 0) || b.total_stats - a.total_stats),
    [cards, sort],
  );
  const dressing = cards.find((c) => c.id === dressId);
  const openAt = shown.findIndex((c) => c.id === openId);

  async function renameCard(id: string, name: string): Promise<string | null> {
    try {
      const res = await fetch(`/api/characters/${id}/rename`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return "改名失敗，請再試一次。";
      const saved = data?.card?.name ?? name;
      setCards((prev) => prev.map((c) => c.id === id ? { ...c, name: saved } : c));
      return null;
    } catch {
      return "網路錯誤，請再試一次。";
    }
  }

  async function saveLook(id: string, look: Look): Promise<string | null> {
    try {
      const res = await fetch(`/api/characters/${id}/look`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ look }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return data?.error ?? "造型存不起來，請再試一次。";
      setCards((prev) => prev.map((c) => c.id === id ? { ...c, look: data?.look ?? look } : c));
      return null;
    } catch {
      return "網路錯誤，請再試一次。";
    }
  }

  async function deleteCard(id: string): Promise<string | null> {
    try {
      const res = await fetch(`/api/characters/${id}`, { method: "DELETE" });
      if (!res.ok) {
        // 409 carries the reason the player can act on (card is on a mission).
        const data = await res.json().catch(() => null);
        return res.status === 409 && data?.error ? data.error : "刪除失敗，請再試一次。";
      }
      setOpenId(null);
      setCards((prev) => prev.filter((c) => c.id !== id));
      return null;
    } catch {
      return "網路錯誤，請再試一次。";
    }
  }

  return (
    <div className="max-w-6xl mx-auto">
      {rolling && (
        <CardRollReveal card={rolling as unknown as RevealCard} onDone={finishReveal} />
      )}

      <div className="flex flex-wrap items-end justify-between gap-4 pt-2 pb-6">
        <div>
          <h1 className="font-serif font-black text-gold text-3xl sm:text-4xl tracking-wide">我的調查員</h1>
          <p className="text-sm text-zinc-300 mt-2">
            {loading ? "載入中..." : cards.length > 0 ? `共 ${cards.length} 位，點卡片看詳細資料。` : "還沒有調查員，先抽第一張卡吧。"}
          </p>
        </div>
        {cards.length > 1 && (
          <div role="group" aria-label="排序" className="inline-flex rounded-lg border border-surface-border overflow-hidden">
            {([["new", "最新"], ["rare", "稀有度"]] as const).map(([v, label]) => (
              <button key={v} type="button" aria-pressed={sort === v} onClick={() => setSort(v)}
                className={`h-11 px-4 text-sm whitespace-nowrap ${sort === v ? "bg-gold text-surface-dark font-bold" : "text-zinc-200 hover:bg-surface-hover"}`}>{label}</button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="border text-sm rounded-lg px-4 py-3 mb-6"
          style={{ background: "rgba(127,29,29,0.2)", borderColor: "rgba(185,28,28,0.5)", color: "#fca5a5" }}>
          {error}
        </div>
      )}

      {!loading && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-5 pb-12">
          <button type="button" onClick={openCard} disabled={opening || openedToday} className="gtap">
            <span className="gcard gcard-back">
              <span className="gcard-in">
                <span className="gcard-line" />
                <span className="flex flex-col items-center gap-3 px-3 text-center">
                  <span className={`grid place-items-center h-14 w-14 rounded-full border ${openedToday ? "border-zinc-600 text-zinc-400" : "border-gold/50 text-gold"}`}><Dices size={26} strokeWidth={1.6} /></span>
                  <span className={`font-serif font-black text-base sm:text-lg ${openedToday ? "text-zinc-300" : "text-gold"}`}>
                    {opening ? "擲骰中..." : openedToday ? "今天抽完了" : "抽取調查員"}
                  </span>
                  <span className="text-[13px] text-zinc-300">
                    {openedToday ? `${nextDrawTime()} 後可以再抽` : `今天還能抽 ${DAILY_LIMIT - todayCount} 次`}
                  </span>
                </span>
              </span>
            </span>
          </button>
          {shown.map((card) => (
            <button key={card.id} type="button" onClick={() => setOpenId(card.id)} aria-label={`查看${card.name}，${card.occupation ?? "調查員"}`} className="gtap">
              <CardFace card={card} fresh={freshIds.includes(card.id)} />
            </button>
          ))}
        </div>
      )}

      {openAt >= 0 && (
        <CardDetail
          card={shown[openAt]}
          scenarioTitles={scenarioTitles}
          onClose={() => setOpenId(null)}
          onStep={shown.length > 1 ? (d) => setOpenId(shown[(openAt + d + shown.length) % shown.length].id) : undefined}
          onRename={(name) => renameCard(shown[openAt].id, name)}
          onDress={() => setDressId(shown[openAt].id)}
          onDelete={() => deleteCard(shown[openAt].id)}
        />
      )}

      {/* Beside the detail, not inside it: a closing dialog also fires onClose
          on the React parents around it. */}
      {dressing && (
        <Wardrobe
          key={dressing.id}
          name={dressing.name}
          occupation={dressing.occupation}
          look={cleanLook(dressing.look)}
          onSave={(look) => saveLook(dressing.id, look)}
          onClose={() => setDressId(null)}
        />
      )}
    </div>
  );
}
