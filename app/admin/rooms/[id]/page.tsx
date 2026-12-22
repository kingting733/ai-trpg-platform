import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { ArrowLeft, Dices, RefreshCw } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveScenarioObjectives } from "@/lib/game/objectives-def";
import type { RollResult } from "@/lib/game/resolution";
import type { StoryDraft } from "@/lib/game/story-relations";
import { LiveRoomBoard } from "@/components/LiveRoomBoard";

export const dynamic = "force-dynamic";

const outcomes: Record<string, string> = { critical_success: "大成功", success: "成功", failure: "失敗", critical_failure: "大失敗" };

// Shows hidden places, clues and endings, so the role check must come before any read.
export default async function AdminRoomPage({ params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/admin/rooms/${params.id}`);
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).single();
  if (me?.role !== "admin") redirect("/admin");

  const db = createAdminClient();
  const [roomResult, playerResult, logResult] = await Promise.all([
    db.from("rooms").select("id, name, status, current_round, location_state, npc_states, objective_progress, scenarios(title, npcs, objectives, winning_targets, each_player_targets, failure_turn_limit, location_graph, endings)").eq("id", params.id).maybeSingle(),
    db.from("characters").select("id, name, hp, san").eq("room_id", params.id),
    db.from("story_logs").select("id, round_number, entry_type, content, roll_result, characters(name)").eq("room_id", params.id)
      .in("entry_type", ["action", "system"]).order("created_at", { ascending: false }).limit(40),
  ]);
  for (const [name, result] of [["rooms", roomResult], ["characters", playerResult], ["story_logs", logResult]] as const)
    if (result.error) console.error(`[admin:room] ${name} read failed for room=${params.id}:`, result.error.message);
  const failed = roomResult.error || playerResult.error || logResult.error;
  const room = roomResult.data as any;
  if (!room && !failed) notFound();
  const scenario = room?.scenarios;
  const draft: StoryDraft = {
    ...(scenario?.location_graph ?? {}),
    npcs: Array.isArray(scenario?.npcs) ? scenario.npcs : [],
    objectives: resolveScenarioObjectives(scenario?.objectives, scenario?.winning_targets, scenario?.each_player_targets),
    endings: Array.isArray(scenario?.endings) ? scenario.endings : [],
    roundLimit: scenario?.failure_turn_limit ?? undefined,
  };

  return <div className="space-y-6 text-sm text-slate-200">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Link href="/admin" className="inline-flex min-h-[40px] items-center gap-1 text-gold hover:underline"><ArrowLeft size={15} />回到管理頁</Link>
      <a href={`/admin/rooms/${params.id}`} className="ml-auto inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-surface-border px-3 text-slate-200 hover:border-gold"><RefreshCw size={14} />重新整理</a>
    </div>
    {failed && <p role="alert" className="rounded-lg border border-red-900/50 bg-red-950/40 px-4 py-3 text-red-300">有些資料讀不到，下面的內容可能不完整。請重新整理再試一次。</p>}
    {room && <>
      <header>
        <h1 className="font-serif text-2xl font-bold text-gold">{room.name}</h1>
        <p className="mt-1 text-slate-300">{scenario?.title ?? "（劇本已刪除）"}，第 {room.current_round} 回合{draft.roundLimit ? "，共 " + draft.roundLimit + " 回合" : ""}</p>
        <p className="mt-1 text-xs text-slate-400">這裡有劇透，只有管理員看得到。只能看，不會改到遊戲。</p>
      </header>
      <LiveRoomBoard draft={draft} saved={{ state: room.location_state, npcStates: room.npc_states, progress: room.objective_progress,
        round: room.current_round ?? 1, players: (playerResult.data ?? []) as any }} />
    </>}
    <section>
      <h2 className="mb-2 font-serif text-lg font-semibold">最近的判定</h2>
      {!logResult.data?.length ? <p className="text-slate-400">{logResult.error ? "讀不到判定紀錄" : "還沒有任何行動"}</p> :
      <ol className="divide-y divide-surface-border rounded-xl border border-surface-border bg-surface-card px-4">
        {(logResult.data ?? []).map((log: any) => {
          const roll = log.roll_result as RollResult | null;
          return <li key={log.id} className="flex gap-3 py-2.5 [overflow-wrap:anywhere]">
            <span className="w-14 shrink-0 text-xs leading-5 text-slate-400">第 {log.round_number} 回合</span>
            <div className="min-w-0">
              <p className={log.entry_type === "system" ? "text-slate-300" : ""}>{log.characters?.name && <span className="text-gold">{log.characters.name}：</span>}{log.content}</p>
              {roll?.requires_check && <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-400"><Dices size={13} />
                {roll.stat_used}：擲出 {roll.d100_roll}，要 {roll.target} 以下，{outcomes[roll.outcome ?? ""] ?? "未判定"}</p>}
              {roll?.san_check && <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-400"><Dices size={13} />
                理智：擲出 {roll.san_check.roll}，要 {roll.san_check.pow} 以下，{roll.san_check.success ? "成功" : "失敗"}，SAN −{roll.san_check.san_loss}</p>}
            </div>
          </li>;
        })}
      </ol>}
    </section>
  </div>;
}
