"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/client";
import { BookOpen, ArrowRight } from "lucide-react";
import { useCreateRoom } from "@/components/useCreateRoom";

interface Scenario {
  id: string;
  title: string;
  genre: string;
  description: string;
  status: "draft" | "pending" | "published";
  max_players: number;
  difficulty: string | null;
  estimated_play_time: number | null;
  created_at: string;
}

const STATUS = {
  published: { label: "已發佈", cls: "bg-green-900/40 text-green-300 border-green-800" },
  pending: { label: "審核中", cls: "bg-amber-900/40 text-amber-300 border-amber-800" },
  draft: { label: "草稿", cls: "bg-slate-700 text-slate-400 border-slate-600" },
};

export default function DashboardPage() {
  const router = useRouter();
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; list: string[] } | null>(null);
  const { createRoom, creatingId, error: createError } = useCreateRoom();

  async function load() {
    const supabase = createClient();
    const user = await currentUser(supabase);
    if (!user) { router.push("/login"); return; }
    const [{ data }, { data: me }] = await Promise.all([
      supabase
        .from("scenarios")
        .select("id, title, genre, description, status, max_players, difficulty, estimated_play_time, created_at")
        .eq("creator_id", user.id)
        .order("created_at", { ascending: false }),
      // Only changes what the button says and calls; the server checks the role.
      supabase.from("users").select("role").eq("id", user.id).single(),
    ]);
    setScenarios(data ?? []);
    setIsAdmin(me?.role === "admin");
    setLoading(false);
  }

  useEffect(() => { load(); }, [router]);

  // Going public always passes the server's checks (checkScenarioQuality): a
  // creator submits for review, an admin approves. Never write "published" from
  // here — an admin's direct write passes the DB trigger and skips every check.
  async function togglePublish(s: Scenario) {
    setToggling(s.id);
    setNotice(null);
    const fail = (text: string, list: string[] = []) => setNotice({ ok: false, text: `「${s.title}」${text}`, list });
    const done = (status: Scenario["status"], text: string) => {
      setScenarios((prev) => prev.map((x) => x.id === s.id ? { ...x, status } : x));
      setNotice({ ok: true, text: `「${s.title}」${text}`, list: [] });
    };
    try {
      if (s.status === "published") {
        const { error } = await createClient().from("scenarios").update({ status: "draft" }).eq("id", s.id);
        if (error) fail(`沒有取消發佈：${error.message}`);
        else done("draft", "已取消發佈，變回草稿。");
        return;
      }
      const res = isAdmin
        ? await fetch(`/api/admin/scenarios/${s.id}/review`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "approve" }),
          })
        : await fetch(`/api/scenarios/${s.id}/submit`, { method: "POST" });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const list = Array.isArray(json?.failures) ? json.failures.map((f: { message: string }) => f.message) : [];
        fail(list.length ? "還不能發佈，請先修好這些地方：" : `沒有成功：${json?.error ?? `HTTP ${res.status}`}`, list);
      } else if (isAdmin) done("published", "已發佈，所有玩家都看得到。");
      else done("pending", "已送出審核，通過後就會出現在劇本列表。");
    } catch (e) {
      console.error("[dashboard:publish]", e);
      fail("沒有成功：網路錯誤，請再試一次。");
    } finally {
      setToggling(null);
    }
  }

  const published = scenarios.filter((s) => s.status === "published").length;

  const playTime = (min: number | null) => {
    if (!min) return null;
    return min >= 60 ? `${Math.round(min / 60 * 10) / 10}h` : `${min}min`;
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-white">創作者後台</h1>
          <p className="text-slate-400 mt-1">管理你的劇本</p>
        </div>
        <Link href="/scenarios/new" className="bg-zinc-800 hover:bg-zinc-700 text-white px-4 py-2 rounded-lg font-medium">
          + 新增劇本
        </Link>
      </div>

      <div className="grid grid-cols-3 gap-4 mb-8">
        {[
          { label: "劇本總數", value: scenarios.length },
          { label: "已發佈", value: published },
          { label: "草稿與審核中", value: scenarios.length - published },
        ].map((s) => (
          <div key={s.label} className="bg-slate-800/50 border border-slate-700 rounded-xl p-5">
            <div className="text-2xl font-bold text-white">{s.value}</div>
            <div className="text-slate-400 text-sm mt-1">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="bg-slate-800/50 border border-slate-700 rounded-xl">
        <div className="p-5 border-b border-slate-700">
          <h2 className="text-lg font-semibold text-white">我的劇本</h2>
        </div>
        {createError && (
          <div role="alert" className="rounded-lg px-4 py-3 text-sm m-5"
            style={{ background: "rgba(127,29,29,0.2)", border: "1px solid rgba(185,28,28,0.4)", color: "#fca5a5" }}>
            {createError}
          </div>
        )}
        {notice && (
          <div role={notice.ok ? "status" : "alert"} className={`rounded-lg px-4 py-3 text-sm m-5 border ${
            notice.ok ? "bg-green-900/20 border-green-800 text-green-300" : "bg-red-900/20 border-red-800 text-red-300"
          }`}>
            {notice.text}
            {notice.list.length > 0 && (
              <ul className="list-disc pl-5 mt-2 space-y-1">
                {notice.list.map((m) => <li key={m}>{m}</li>)}
              </ul>
            )}
          </div>
        )}
        {loading ? (
          <div className="p-12 text-center text-slate-500">載入中...</div>
        ) : scenarios.length === 0 ? (
          <div className="p-12 text-center text-slate-500">
            <div className="mb-3 flex justify-center"><BookOpen size={36} strokeWidth={1.5} /></div>
            <p>尚無劇本，建立你的第一個吧！</p>
            <Link href="/scenarios/new" className="inline-flex items-center gap-1 text-zinc-100 hover:text-white text-sm mt-2">
              建立劇本 <ArrowRight size={14} strokeWidth={2} />
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-slate-700">
            {scenarios.map((s) => (
              <div key={s.id} className="p-5 flex items-start gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="font-medium text-white truncate">{s.title}</span>
                    <span className={`text-xs px-2 py-0.5 rounded border shrink-0 ${(STATUS[s.status] ?? STATUS.draft).cls}`}>
                      {(STATUS[s.status] ?? STATUS.draft).label}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-3 text-xs text-slate-500 mb-1">
                    <span>{s.genre}</span>
                    {s.difficulty && <span>{{ Story: "故事", Normal: "普通", Hard: "困難", Nightmare: "噩夢" }[s.difficulty] ?? s.difficulty}</span>}
                    <span>最多 {s.max_players} 人</span>
                    {s.estimated_play_time && <span>{playTime(s.estimated_play_time)}</span>}
                  </div>
                  <p className="text-slate-400 text-sm line-clamp-1">{s.description}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {s.status !== "published" && (
                    <button
                      type="button"
                      onClick={() => createRoom(s.id)}
                      disabled={creatingId !== null}
                      className="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
                    >
                      {creatingId === s.id ? "建立中..." : "試玩"}
                    </button>
                  )}
                  <Link
                    href={`/scenarios/${s.id}/edit`}
                    className="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    編輯
                  </Link>
                  <button
                    onClick={() => togglePublish(s)}
                    disabled={toggling === s.id || (s.status === "pending" && !isAdmin)}
                    className={`text-xs px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 ${
                      s.status === "published"
                        ? "bg-slate-700 hover:bg-red-900/40 text-slate-300 hover:text-red-300"
                        : "bg-zinc-700 hover:bg-zinc-800 text-white"
                    }`}
                  >
                    {toggling === s.id ? "..." : s.status === "published" ? "取消發佈" : isAdmin ? "發佈" : s.status === "pending" ? "等待審核" : "送出審核"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
