"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { ArrowUp, MessageCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Sheet } from "@/components/RoomUI";

interface ChatMessage {
  id: string;
  room_id: string;
  user_id: string;
  author_name: string;
  body: string;
  created_at: string;
}

/**
 * Out-of-character player chat for a game room. Self-contained: renders its own
 * button (with an unread badge) where it is placed, and a drawer. Live
 * updates arrive via a Supabase Realtime subscription on room_messages, which
 * stays active even while the drawer is closed so the unread count keeps ticking.
 *
 * These messages are NOT part of story_logs and are never sent to the AI GM.
 */
export function ChatDrawer({
  roomId,
  currentUserId,
  authorName,
}: {
  roomId: string;
  currentUserId: string | null;
  authorName: string;
}) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const openRef = useRef(open);
  openRef.current = open;
  const listRef = useRef<HTMLDivElement>(null);

  const addMessage = useCallback((m: ChatMessage) => {
    setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
    if (!openRef.current && m.user_id !== currentUserId) {
      setUnread((u) => u + 1);
    }
  }, [currentUserId]);

  // Initial load + realtime subscription (kept alive regardless of open state).
  useEffect(() => {
    const supabase = createClient();
    let active = true;

    (async () => {
      const { data } = await supabase
        .from("room_messages")
        .select("*")
        .eq("room_id", roomId)
        .order("created_at", { ascending: true })
        .limit(200);
      if (active && data) setMessages(data as ChatMessage[]);
    })();

    const channel = supabase
      .channel(`room-chat-${roomId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "room_messages", filter: `room_id=eq.${roomId}` },
        (payload) => addMessage(payload.new as ChatMessage),
      )
      .subscribe();

    return () => { active = false; supabase.removeChannel(channel); };
  }, [roomId, addMessage]);

  // Keep the newest message in view while open.
  useEffect(() => {
    if (open) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, open]);

  async function send() {
    const body = draft.trim();
    if (!body || !currentUserId || sending) return;
    setSending(true);
    setDraft("");
    const supabase = createClient();
    const { data, error } = await supabase
      .from("room_messages")
      .insert({ room_id: roomId, user_id: currentUserId, author_name: authorName, body })
      .select("*")
      .single();
    // Optimistic echo — realtime will dedupe by id.
    if (!error && data) addMessage(data as ChatMessage);
    else {
      console.error("[chat] send failed:", error);
      setDraft(body); // give the words back instead of losing them
    }
    setSending(false);
  }

  return (
    <>
      <button type="button" className="icon-btn is-bare relative" onClick={() => { setOpen(true); setUnread(0); }}
        aria-label={`玩家聊天${unread ? `，${unread} 則新訊息` : ""}`}>
        <MessageCircle size={21} />
        {unread > 0 && <span className="rm-badge">{unread > 99 ? "99+" : unread}</span>}
      </button>

      {open && (
        <Sheet side title="玩家聊天" onClose={() => setOpen(false)}>
          <p className="text-sm text-zinc-400 -mt-3 mb-5 shrink-0">只有玩家看得到，主持人不會看到。</p>
          <div ref={listRef} className="rm-chat-list">
            {messages.length === 0 && <p className="text-sm text-zinc-400">還沒有訊息，跟隊友打個招呼吧。</p>}
            {messages.map((m) => {
              const mine = m.user_id === currentUserId;
              return (
                <div key={m.id} className={`max-w-[85%] ${mine ? "justify-self-end text-right" : ""}`}>
                  {!mine && <p className="text-[13px] text-gold mb-1">{m.author_name}</p>}
                  <p className={`rm-bubble break-words max-w-full ${mine ? "is-me" : ""}`}>{m.body}</p>
                </div>
              );
            })}
          </div>
          <form className="rm-say shrink-0" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} disabled={!currentUserId}
              aria-label="聊天訊息" placeholder={currentUserId ? "跟隊友說..." : "登入後就能聊天"} />
            <button type="submit" disabled={!currentUserId || !draft.trim() || sending} aria-label="送出訊息"><ArrowUp size={22} strokeWidth={2.6} /></button>
          </form>
        </Sheet>
      )}
    </>
  );
}
