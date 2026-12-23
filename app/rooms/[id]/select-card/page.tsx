"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Layers, ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { CardDetail, CardFace, type CharacterCard } from "@/components/InvestigatorCard";

export default function SelectCardPage({ params }: { params: { id: string } }) {
  const router = useRouter();
  const [cards, setCards]         = useState<CharacterCard[]>([]);
  const [loading, setLoading]     = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openId, setOpenId]       = useState<string | null>(null);
  const [busyCardIds, setBusyCardIds] = useState<Set<string>>(new Set());
  const [scenarioTitles, setScenarioTitles] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [error, setError]         = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push("/login"); return; }

      const { data: existing } = await supabase
        .from("characters").select("id")
        .eq("user_id", user.id).eq("room_id", params.id).single();
      if (existing) { router.push(`/rooms/${params.id}`); return; }

      const { data } = await supabase
        .from("character_cards").select("*")
        .eq("user_id", user.id)
        .order("total_stats", { ascending: false });
      setCards((data as CharacterCard[]) ?? []);
      // Cards away on an interlude mission can't join a room (a DB trigger
      // also enforces this server-side; here we just grey them out).
      const { data: missions } = await supabase
        .from("card_missions")
        .select("card_id")
        .eq("user_id", user.id)
        .is("claimed_at", null);
      setBusyCardIds(new Set((missions ?? []).map((m: any) => m.card_id as string)));
      setLoading(false);

      const ids = Array.from(new Set(((data as CharacterCard[]) ?? []).flatMap((c) => c.cleared_scenarios ?? [])));
      if (ids.length > 0) {
        const { data: scen } = await supabase.from("scenarios").select("id, title").in("id", ids);
        setScenarioTitles(Object.fromEntries((scen ?? []).map((x: any) => [x.id, x.title])));
      }
    }
    load();
  }, [params.id, router]);

  async function confirmCard() {
    if (!selectedId) return;
    setConfirming(true); setError(null);

    // SECURITY: the server derives every stat from the card row itself — the
    // client only names WHICH card (phase-2 hardening; direct `characters`
    // inserts are policy-blocked).
    try {
      const res = await fetch(`/api/rooms/${params.id}/select-card`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: selectedId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        setError(j?.error ?? "選擇失敗，請再試一次。");
        setConfirming(false); return;
      }
    } catch {
      setError("網路錯誤，請再試一次。");
      setConfirming(false); return;
    }

    router.push(`/rooms/${params.id}`);
  }

  if (loading) return <div className="text-center text-zinc-600 py-20">載入調查員中...</div>;

  if (cards.length === 0) {
    return (
      <div className="max-w-lg mx-auto text-center py-24">
        <div className="mb-4 opacity-50 flex justify-center"><Layers size={48} strokeWidth={1.5} /></div>
        <h2 className="font-serif text-2xl mb-2" style={{ color: "#e4d8be" }}>尚無調查員</h2>
        <p className="text-zinc-500 mb-6">你需要至少一位調查員才能遊玩。請先抽取每日卡。</p>
        <Link href="/characters"
          className="inline-flex items-center gap-1 px-6 py-3 rounded-lg font-serif text-sm transition-all hover:brightness-110"
          style={{ background: "linear-gradient(180deg,#c9a96e,#a8884f)", color: "#0c0a07" }}>
          前往我的調查員 <ArrowRight size={16} strokeWidth={2} />
        </Link>
      </div>
    );
  }

  const selected = cards.find((c) => c.id === selectedId);
  const openAt = cards.findIndex((c) => c.id === openId);

  return (
    <div className="max-w-6xl mx-auto">
      <div className="pt-2 pb-6">
        <h1 className="font-serif font-black text-gold text-3xl sm:text-4xl tracking-wide">選擇調查員</h1>
        <p className="text-sm text-zinc-300 mt-2">選一位參加這次冒險。進入房間後就不能換人。</p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg px-4 py-3 text-sm mb-6"
          style={{ background: "rgba(127,29,29,0.2)", border: "1px solid rgba(185,28,28,0.4)", color: "#fca5a5" }}>
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-5 mb-8">
        {cards.map((card) => {
          const busy = busyCardIds.has(card.id);
          const isSelected = selectedId === card.id;
          return (
            <button key={card.id} type="button" disabled={busy} aria-pressed={isSelected}
              aria-label={`${card.name}，${card.occupation ?? "調查員"}${busy ? "，出任務中" : ""}`}
              onClick={() => setSelectedId(isSelected ? null : card.id)}
              className={`gtap ${busy ? "opacity-60" : ""}`}>
              <CardFace card={card} busy={busy} selected={isSelected} />
            </button>
          );
        })}
      </div>

      {/* Confirm bar — sticky to the bottom of the viewport so it's always
          reachable on phones without scrolling the full card list. */}
      <div className="sticky bottom-0 z-20 -mx-4 px-4 py-3 border-t border-surface-border bg-surface-dark flex flex-wrap items-center gap-3">
        {selected ? (
          <>
            <div className="min-w-0 flex-1 basis-40">
              <p className="font-serif font-bold text-[#f0e6cf] truncate">{selected.name}</p>
              <p className="text-[13px] text-zinc-300">生命 {selected.hp}，理智 {selected.san}，魔力 {selected.mp}</p>
            </div>
            <button type="button" onClick={() => setOpenId(selected.id)}
              className="h-12 px-5 rounded-lg border border-gold/50 text-gold text-sm hover:bg-gold/10">查看資料</button>
          </>
        ) : (
          <p className="flex-1 basis-40 text-sm text-zinc-300">
            先點一張卡。<Link href="/characters" className="text-gold underline underline-offset-4 decoration-gold/40 hover:text-gold-light">抽取更多調查員</Link>
          </p>
        )}
        <button type="button" onClick={confirmCard} disabled={!selectedId || confirming}
          className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto h-12 px-8 rounded-lg bg-gold hover:bg-gold-light text-surface-dark font-serif font-bold text-base disabled:opacity-40 disabled:cursor-not-allowed">
          {confirming ? "進入房間中..." : <>帶這位出戰 <ArrowRight size={16} strokeWidth={2} /></>}
        </button>
      </div>

      {openAt >= 0 && (
        <CardDetail
          card={cards[openAt]}
          scenarioTitles={scenarioTitles}
          onClose={() => setOpenId(null)}
          onStep={cards.length > 1 ? (d) => setOpenId(cards[(openAt + d + cards.length) % cards.length].id) : undefined}
          onPick={() => setSelectedId(cards[openAt].id)}
          pickDisabled={busyCardIds.has(cards[openAt].id)}
        />
      )}
    </div>
  );
}
