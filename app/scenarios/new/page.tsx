"use client";
import { StoryRelations } from "@/components/StoryRelations";
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Sparkles, Lock, Map, Theater } from "lucide-react";
import Link from "next/link";
import type { ImportedScenario } from "@/lib/ai/import-scenario";
import type { QualityFailure } from "@/lib/game/scenario-quality";
import type { ImportReport } from "@/lib/ai/import-report";
import { ImportReportPanel } from "@/components/ImportReportPanel";
import type { NpcEntry } from "@/lib/ai/gm";
import { newNpcId } from "@/lib/game/npc";
import { CoverImageUpload } from "@/components/CoverImageUpload";
import { LocationGraphEditor } from "@/components/LocationGraphEditor";
import { coerceLocationGraph, nodesFromLegacyLocations, type LocationNode, type NpcPlacement, type NpcEncounter, type ContainerDef, type EdgeDef, type TravelMode } from "@/lib/game/locations";
import { EndingsEditor, emptyEnding } from "@/components/EndingsEditor";
import { coerceEndings, type ScenarioEnding } from "@/lib/game/endings";
import { NpcRosterEditor } from "@/components/NpcRosterEditor";
import { ScenarioFormGuide } from "@/components/ScenarioFormGuide";
import { ScenarioObjectivesEditor } from "@/components/ScenarioObjectivesEditor";
import {
  type ScenarioObjective,
  coerceScenarioObjectives,
  objectivesFromLegacyText,
  objectiveOptions,
} from "@/lib/game/objectives-def";

const GENRES = ["Fantasy", "Cyberpunk", "Horror", "Sci-Fi", "Mystery", "Historical", "Other"];
const DIFFICULTIES = ["Story", "Normal", "Hard", "Nightmare"] as const;
type Difficulty = typeof DIFFICULTIES[number];
type Tab = "player" | "world" | "gm" | "relations";
type Status = "draft" | "published";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm text-slate-400 mb-1">{label}</label>
      {hint && <p className="text-xs text-slate-500 mb-2">{hint}</p>}
      {children}
    </div>
  );
}

const inputCls = "w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-zinc-500";
const taCls = `${inputCls} resize-none`;

function emptyNpc(): NpcEntry {
  return { id: newNpcId(), name: "", hp: 10, mp: 5, str: 50, con: 50, siz: 50, dex: 50, app: 50, int: 50, pow: 50, edu: 50, luck: 50, personality: "", goal: "" };
}

export default function NewScenarioPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<Tab>("player");
  // Room or region the relations tab asked the map editor to open.
  const [storyPlace, setStoryPlace] = useState<string>();

  // Player-facing
  const [title, setTitle] = useState("");
  const [genre, setGenre] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("Normal");
  const [description, setDescription] = useState("");
  const [objective, setObjective] = useState("");
  const [maxPlayers, setMaxPlayers] = useState(4);
  const [estimatedPlayTime, setEstimatedPlayTime] = useState("");
  const [tags, setTags] = useState("");

  // GM-only: World & Story
  const [openingScene, setOpeningScene] = useState("");
  const [sourceDocument, setSourceDocument] = useState("");
  const [objectives, setObjectives] = useState<ScenarioObjective[]>([]);
  const [failureConditions, setFailureConditions] = useState("");
  const [failureTurnLimit, setFailureTurnLimit] = useState("");

  const [coverImageUrl, setCoverImageUrl] = useState("");

  // GM-only: GM Toolkit
  const [endingConditions, setEndingConditions] = useState("");
  const [gmNotes, setGmNotes] = useState("");
  const [npcs, setNpcs] = useState<NpcEntry[]>([]);
  const [locNodes, setLocNodes] = useState<LocationNode[]>([]);
  const [locContainers, setLocContainers] = useState<ContainerDef[]>([]);
  const [locEdges, setLocEdges] = useState<EdgeDef[]>([]);
  // New scenarios start in map mode — the visual editor is the default
  // authoring experience; the editor offers a switch back to free mode.
  const [locTravelMode, setLocTravelMode] = useState<TravelMode>("edges");
  const [locNpcPlacements, setLocNpcPlacements] = useState<NpcPlacement[]>([]);
  const [locNpcEncounters, setLocNpcEncounters] = useState<NpcEncounter[]>([]);
  const [endings, setEndings] = useState<ScenarioEnding[]>([]);

  const [language, setLanguage] = useState("zh-TW");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qualityFailures, setQualityFailures] = useState<QualityFailure[]>([]);
  const [success, setSuccess] = useState<string | null>(null);

  // AI Import
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [importReport, setImportReport] = useState<ImportReport | null>(null);

  function applyImport(d: ImportedScenario) {
    setTitle(d.title ?? "");
    setGenre(d.genre ?? "");
    setDifficulty((d.difficulty as Difficulty) ?? "Normal");
    setDescription(d.description ?? "");
    setObjective(d.objective ?? "");
    setMaxPlayers(d.max_players ?? 4);
    setEstimatedPlayTime(d.estimated_play_time ? String(d.estimated_play_time) : "");
    setTags((d.tags ?? []).join(", "));
    setOpeningScene(d.opening_scene ?? "");
    setNpcs(d.npcs ?? []);
    const importedObjectives = coerceScenarioObjectives((d as any).objectives);
    setObjectives(importedObjectives.length ? importedObjectives : objectivesFromLegacyText(d.winning_targets, d.each_player_targets));
    setFailureConditions(d.failure_conditions ?? "");
    setFailureTurnLimit(d.failure_turn_limit != null ? String(d.failure_turn_limit) : "");
    setEndingConditions(d.ending_conditions ?? "");
    setGmNotes(d.gm_notes ?? "");
    const importedGraph = coerceLocationGraph((d as any).location_graph);
    const importedNodes = importedGraph?.nodes ?? [];
    setLocNodes(importedNodes.length ? importedNodes : nodesFromLegacyLocations(d.locations ?? []));
    setLocContainers(importedGraph?.containers ?? []);
    setLocEdges(importedGraph?.edges ?? []);
    setLocNpcPlacements(importedGraph?.npc_placements ?? []);
    setLocNpcEncounters(importedGraph?.npc_encounters ?? []);
    // Map-mode JSON keeps its routes. Flat graphs (what AI imports produce) have
    // nothing to walk along, so they stay playable in free mode; the creator can
    // 升級為地圖模式 and draw paths afterwards.
    if (importedNodes.length || (d.locations ?? []).length) {
      const hasRoutes = !!importedGraph && (importedGraph.edges.length > 0 || importedGraph.containers.length > 0);
      setLocTravelMode(hasRoutes ? importedGraph!.travel_mode : "free");
    }
    setEndings(coerceEndings((d as any).endings));
    if (d.language) setLanguage(d.language);
    setActiveTab("player");
  }

  /** Import scenario JSON pasted straight from the creator's own LLM chat.
   *  Same analyzer and same validation as the file path — only the transport
   *  differs — so it lands on the no-AI fast path and returns an import report. */
  async function handlePasteImport() {
    const text = pasteText.trim();
    if (!text) return;

    setImportError(null);
    setImportNote(null);
    setImportReport(null);
    setSuccess(null);
    setError(null);
    setImporting(true);
    try {
      const res = await fetch("/api/scenarios/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) {
        setImportError(json?.error ?? `匯入失敗（HTTP ${res.status}）。`);
        return;
      }
      applyImport(json.scenario as ImportedScenario);
      if (typeof json.sourceDocument === "string") setSourceDocument(json.sourceDocument);
      if (json.report) setImportReport(json.report as ImportReport);
      setImportNote(
        json.viaJson
          ? "已直接匯入你的 JSON（未經 AI 重新詮釋）。請檢閱下方報告與各分頁內容後再儲存。"
          : "貼上的內容不是本平台的 JSON 格式，已改用 AI 分析預填。請逐一檢閱。"
      );
      setPasteText("");
    } catch {
      setImportError("網路錯誤，請再試一次。");
    } finally {
      setImporting(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setImportError(null);
    setImportNote(null);
    setImportReport(null);
    setSuccess(null);
    setError(null);

    if (file.size > 2 * 1024 * 1024) {
      setImportError("File too large. Maximum size is 2MB.");
      return;
    }

    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/scenarios/import", { method: "POST", body: fd });

      const ct = res.headers.get("content-type") ?? "";
      const isJson = ct.includes("application/json");
      const json = isJson ? await res.json().catch(() => null) : null;

      if (!res.ok || !json) {
        if (res.status === 504 || res.status === 408 || (!json && res.status >= 500)) {
          setImportError("匯入逾時：文件太長，AI 分析超過伺服器時間上限。請縮短文件、分段匯入，或稍後再試。");
        } else {
          setImportError(json?.error ?? `匯入失敗（HTTP ${res.status}）。請稍後再試或改用手動填寫。`);
        }
        return;
      }

      applyImport(json.scenario as ImportedScenario);
      if (typeof json.sourceDocument === "string") setSourceDocument(json.sourceDocument);
      if (json.report) setImportReport(json.report as ImportReport);
      setImportNote(
        `已從「${file.name}」匯入。${json.viaJson ? "檔案本身即為本平台 JSON，已直接匯入（未經 AI）。" : "AI 已預填以下欄位 —"} ` +
          "請逐一檢閱並編輯，然後選擇儲存為草稿或發佈。" +
          (json.truncated ? "（文件過長，僅分析了前段內容。）" : "")
      );
    } catch (e: any) {
      const msg = e?.message ?? "";
      setImportError(
        msg.includes("fetch") || msg === "" || msg.includes("Failed to fetch") || msg.includes("network")
          ? "匯入逾時或網路錯誤。文件過長時分析需較多時間，請再試一次或縮短文件。"
          : `匯入失敗：${msg}`
      );
    } finally {
      setImporting(false);
    }
  }

  // Publishing is no longer something the editor can do: a scenario is saved
  // as a draft and then SUBMITTED for review (/api/scenarios/[id]/submit,
  // which enforces the mechanical bar). The DB trigger refuses a non-admin
  // publish outright, so this is the only path that works.
  async function handleSave(status: Status, thenSubmit = false) {
    if (!title.trim()) { setActiveTab("player"); setError("標題為必填項目。"); return; }
    if (!genre) { setActiveTab("player"); setError("類型為必填項目。"); return; }
    if (!difficulty) { setActiveTab("player"); setError("難度為必填項目。"); return; }
    if (!description.trim()) { setActiveTab("player"); setError("描述為必填項目。"); return; }
    if (!objective.trim()) { setActiveTab("player"); setError("目標為必填項目。"); return; }
    const mp = Number(maxPlayers);
    if (mp < 1 || mp > 6) { setActiveTab("player"); setError("玩家人數必須在 1 至 6 之間。"); return; }

    setSaving(true);
    setError(null);
    setSuccess(null);

    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push("/login"); return; }

    const tagList = tags.split(",").map((t) => t.trim()).filter(Boolean);
    const ept = estimatedPlayTime ? parseInt(estimatedPlayTime) : null;

    // Structured objectives are the source of truth; mirror them into the legacy
    // winning/each-player text columns so any other reader stays in sync.
    const cleanObjectives = objectives.filter((o) => o.text.trim());
    const partyText = cleanObjectives.map((o) => o.text.trim()).join("\n") || null;
    // each_player_targets is retired (all objectives are team-wide); clear it so
    // no legacy reader resurrects old per-player lines.
    const eachText = null;

    const { data, error: insertError } = await supabase
      .from("scenarios")
      .insert({
        creator_id: user.id,
        title: title.trim(),
        genre,
        difficulty,
        description: description.trim(),
        objective: objective.trim(),
        max_players: mp,
        estimated_play_time: ept || null,
        tags: tagList,
        opening_scene: openingScene.trim() || null,
        npcs,
        objectives: cleanObjectives,
        winning_targets: partyText,
        each_player_targets: eachText,
        failure_conditions: failureConditions.trim() || null,
        failure_turn_limit: failureTurnLimit ? parseInt(failureTurnLimit) : null,
        ending_conditions: endingConditions.trim() || null,
        gm_notes: gmNotes.trim() || null,
        source_document: sourceDocument.trim() || null,
        cover_image_url: coverImageUrl.trim() || null,
        location_graph: locNodes.length
          ? coerceLocationGraph({
              nodes: locNodes,
              containers: locContainers,
              edges: locEdges,
              travel_mode: locTravelMode,
              npc_placements: locNpcPlacements,
              npc_encounters: locNpcEncounters,
            })
          : null,
        endings: endings.length ? endings : [],
        language,
        status: "draft",
      })
      .select("id")
      .single();

    if (insertError || !data) { setSaving(false); setError(insertError?.message ?? "Failed to save"); return; }

    if (thenSubmit) {
      const res = await fetch(`/api/scenarios/${data.id}/submit`, { method: "POST" });
      const json = await res.json().catch(() => null);
      setSaving(false);
      if (!res.ok) {
        // 422 carries the specific list of what is missing — showing it is the
        // entire value of the bar; a bare "not good enough" would be useless.
        setQualityFailures(Array.isArray(json?.failures) ? json.failures : []);
        setError(json?.error ?? "送審失敗。");
        setSuccess("草稿已儲存（尚未送審）。");
        return;
      }
      setQualityFailures([]);
      setSuccess("已送出審核！通過後就會出現在劇本列表。");
      setTimeout(() => router.push("/dashboard"), 1200);
      return;
    }

    setSaving(false);
    setSuccess("已儲存為草稿。");
    setTimeout(() => router.push("/dashboard"), 900);
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "player", label: "玩家資訊" },
    { id: "world", label: "世界與故事" },
    { id: "gm", label: "主持人工具" },
    { id: "relations", label: "故事總覽" },
  ];

  const gmBanner = (
    <div className="bg-amber-950/40 border border-amber-900/50 rounded-lg px-4 py-2.5 text-xs text-amber-300/90">
      僅供主持人 — 玩家在劇本瀏覽或詳情頁面將看不到此內容。
    </div>
  );

  return (
    <div className={`${activeTab === "relations" ? "max-w-6xl" : "max-w-3xl"} mx-auto`}>
      <h1 className="text-3xl font-bold text-white mb-2">建立劇本</h1>
      <p className="text-slate-400 mb-6">建立新的 TRPG 冒險 — 手動填寫表格，或匯入故事文件快速預填。</p>

      <ScenarioFormGuide />

      {/* AI Import */}
      <div className="bg-gradient-to-r from-zinc-800/40 to-slate-800/30 border border-zinc-700/50 rounded-xl p-5 mb-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-white font-semibold flex items-center gap-2">
              <Sparkles size={18} strokeWidth={2} /> 從故事文件匯入
            </h2>
            <p className="text-slate-400 text-sm mt-1">
              上傳 <span className="text-slate-300">.txt</span>、<span className="text-slate-300">.md</span>、{" "}
              <span className="text-slate-300">.json</span> 或{" "}
              <span className="text-slate-300">.docx</span>（最大 2MB）。AI 讀取後自動預填表格；
              若檔案已是本平台的劇本 JSON 格式則直接匯入（不經 AI、即時完成）。
              不會自動儲存或發佈 — 你需逐一確認所有內容。
            </p>
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-white px-4 py-2 rounded-lg font-medium whitespace-nowrap"
          >
            {importing ? "分析中..." : "上傳文件"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.markdown,.json,.docx"
            onChange={handleFileSelect}
            className="hidden"
          />
        </div>
        {importing && (
          <p className="text-white text-xs mt-3">正在讀取文件並詢問 AI，這可能需要幾秒鐘。</p>
        )}
        {importError && (
          <div className="mt-3 bg-red-900/30 border border-red-700 text-red-300 text-sm rounded-lg px-3 py-2">{importError}</div>
        )}
        {/* Paste path — most people copy JSON out of a chat window rather than
            saving a file first. */}
        <div className="mt-4 pt-4 border-t border-zinc-700/50">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
            <p className="text-slate-400 text-sm">
              已經用自己的 AI 產生好 JSON？直接貼上即可（不經我們的 AI、即時完成）。
            </p>
            <Link href="/scenarios/prompt" className="text-xs text-gold hover:brightness-125 underline decoration-dotted whitespace-nowrap">
              取得產生 JSON 的 Prompt →
            </Link>
          </div>
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={4}
            placeholder='把 AI 產生的 JSON 貼在這裡，以 { 開頭…'
            disabled={importing}
            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white text-xs font-mono placeholder-slate-600 focus:outline-none focus:border-zinc-500 resize-y disabled:opacity-60"
          />
          <button
            type="button"
            onClick={handlePasteImport}
            disabled={importing || !pasteText.trim()}
            className="mt-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg text-sm font-medium"
          >
            {importing ? "匯入中..." : "匯入貼上的 JSON"}
          </button>
        </div>
        {importReport && <div className="mt-3"><ImportReportPanel report={importReport} /></div>}
        {importNote && (
          <div className="mt-3 bg-green-900/30 border border-green-700 text-green-300 text-sm rounded-lg px-3 py-2">{importNote}</div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 mb-6 bg-slate-900 rounded-lg p-1">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => { setStoryPlace(undefined); setActiveTab(tab.id); }}
            className={`flex-1 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === tab.id ? "bg-zinc-800 text-white" : "text-slate-400 hover:text-white"
            }`}
          >
            {tab.id !== "player" && <Lock size={12} strokeWidth={2} className="inline-block mr-1 opacity-60" />}
            {tab.label}
          </button>
        ))}
      </div>

      {error && <div className="mb-4 bg-red-900/30 border border-red-700 text-red-300 text-sm rounded-lg px-4 py-3">{error}</div>}
      {success && <div className="mb-4 bg-green-900/30 border border-green-700 text-green-300 text-sm rounded-lg px-4 py-3">{success}</div>}
      {qualityFailures.length > 0 && (
        <div className="mb-4 rounded-lg px-4 py-3 text-sm"
          style={{ background: "rgba(120,53,15,0.25)", border: "1px solid rgba(180,83,9,0.5)", color: "#fcd34d" }}>
          <p className="mb-2 font-medium">送審前還差這些（都補齊後再按一次「送出審核」）：</p>
          <ul className="space-y-1 list-disc list-inside text-[13px]" style={{ color: "#fde68a" }}>
            {qualityFailures.map((f) => <li key={f.key}>{f.message}</li>)}
          </ul>
        </div>
      )}

      <div className="bg-slate-800/50 border border-slate-700 rounded-xl p-6">
        {activeTab === "player" && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="標題 *">
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例：失落的神廟" className={inputCls} />
              </Field>
              <Field label="類型 *">
                <select value={genre} onChange={(e) => setGenre(e.target.value)} className={inputCls}>
                  <option value="">選擇類型...</option>
                  {GENRES.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <Field label="難度 *">
                <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)} className={inputCls}>
                  {DIFFICULTIES.map((d) => <option key={d} value={d}>{{ Story: "故事", Normal: "普通", Hard: "困難", Nightmare: "噩夢" }[d] ?? d}</option>)}
                </select>
              </Field>
              <Field label="最多玩家（1–6）">
                <input type="number" value={maxPlayers} onChange={(e) => setMaxPlayers(Number(e.target.value))} min={1} max={6} className={inputCls} />
              </Field>
              <Field label="預計遊玩時間（分鐘）">
                <input type="number" value={estimatedPlayTime} onChange={(e) => setEstimatedPlayTime(e.target.value)} placeholder="例：60" className={inputCls} />
              </Field>
            </div>
            <Field label="描述 *" hint="顯示給玩家的簡短說明。">
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="這是什麼樣的冒險？" className={taCls} />
            </Field>
            <Field label="目標 *" hint="玩家需完成什麼才能獲勝？">
              <textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={2} placeholder="在黎明前抵達內室並取回碎片。" className={taCls} />
            </Field>
            <Field label="標籤（逗號分隔）" hint="幫助玩家找到你的劇本。例：地下城、可單人、黑暗">
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="地下城, 可單人, 黑暗, 調查" className={inputCls} />
            </Field>
            <Field label="封面圖片" hint="上傳一張圖片作為劇本封面，顯示在劇本庫中。建議比例 16:9，暗色系氛圍圖效果最佳。">
              <CoverImageUpload value={coverImageUrl} onChange={setCoverImageUrl} />
            </Field>
            <Field label="劇本語言" hint="AI 主持人將以此語言進行遊戲敘述。">
              <select value={language} onChange={(e) => setLanguage(e.target.value)} className={inputCls}>
                <option value="zh-TW">繁體中文</option>
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="ko">한국어</option>
              </select>
            </Field>
          </div>
        )}

        <StoryRelations active={activeTab === "relations"} onEdit={(tab, place) => { setStoryPlace(place); setActiveTab(tab); }}
          onReturn={() => setActiveTab("relations")}
          nodes={locNodes} containers={locContainers} edges={locEdges} travel_mode={locTravelMode}
          npc_placements={locNpcPlacements} npc_encounters={locNpcEncounters}
          npcs={npcs} objectives={objectives} endings={endings} roundLimit={parseInt(failureTurnLimit)} />

        {activeTab === "world" && (
          <div className="flex flex-col gap-4">
            {gmBanner}
            <Field label="開場場景" hint="AI 主持人將以此作為第一幕的敘述基礎，請生動地設定氛圍。">
              <textarea value={openingScene} onChange={(e) => setOpeningScene(e.target.value)} rows={5}
                placeholder="夜幕低垂，一行人來到了佈滿苔蘚的古老神廟腳下。火把的光芒在雕刻的石臉上搖曳..."
                className={taCls} />
            </Field>
            <Field label="完整故事原文 / Full Story" hint="AI 主持人遊玩時可參考的完整故事原文（匯入時自動填入）。建議 8,000–15,000 字元以內。保留它能讓主持人掌握全貌，而非僅看摘要。可手動編輯或貼上。">
              <textarea value={sourceDocument} onChange={(e) => setSourceDocument(e.target.value)} rows={6}
                placeholder="匯入故事文件後，完整原文會顯示於此。也可直接貼上整篇故事。"
                className={taCls} />
              {sourceDocument && (
                <p className="text-xs text-slate-500 mt-1">目前長度：{sourceDocument.length.toLocaleString()} 字元</p>
              )}
            </Field>
            <Field label="目標（Objective Tracker）" hint="每一條是一件主持人會在敘事裡明寫出來的事（全隊共有）。系統逐一追蹤完成狀態，供「多重結局」與「地點解鎖」引用。若未自訂結局，所有必要目標達成時自動以勝利結束。寫法規則見下方。">
              <ScenarioObjectivesEditor objectives={objectives} onChange={setObjectives}
                nodeOptions={locNodes.filter((n) => n.id).map((n) => ({ id: n.id, name: n.name }))}
                regionOptions={locContainers.filter((c) => c.id).map((c) => ({ id: c.id, name: c.name }))}
                itemOptions={locNodes.flatMap((n) => n.evidence ?? []).filter((e) => e.id).map((e) => ({ id: e.id, name: e.name }))}
                tagOptions={Array.from(new Set(locNodes.flatMap((n) => n.evidence ?? []).flatMap((e) => e.tags ?? []))).filter(Boolean)}
                npcOptions={npcs.filter((n) => n.name).map((n) => ({ id: n.id || n.name, name: n.name }))} />
            </Field>
            <div className="flex flex-col gap-3">
              <Field label="失敗提示（敘事用）" hint="提醒 AI 主持人哪些發展屬於不利／失敗走向——每行一項。僅作為敘事引導，不會自動結束遊戲；若要在特定情況自動以失敗結束，請改用下方「多重結局」設定失敗結局。">
                <textarea value={failureConditions} onChange={(e) => setFailureConditions(e.target.value)} rows={3}
                  placeholder={"聖石被敵人奪走\n神廟在隊伍逃出前坍塌"}
                  className={taCls} />
              </Field>
              <Field label="回合上限" hint="達到此回合數時自動以失敗結束遊戲（確定性判定，無需 AI）。留空表示無上限。">
                <input type="number" value={failureTurnLimit} onChange={(e) => setFailureTurnLimit(e.target.value)}
                  placeholder="例：20" min={1} className={inputCls} />
              </Field>
            </div>
          </div>
        )}

        {activeTab === "gm" && (
          <div className="flex flex-col gap-4">
            {gmBanner}
            <Field label="主持人補充備注" hint="其他背景資訊、氛圍說明或 AI 主持人的特殊指示。">
              <textarea value={gmNotes} onChange={(e) => setGmNotes(e.target.value)} rows={4}
                placeholder="獎勵有創意的解決方案。若玩家提早找到隱藏通道，可直接推進至最終對決。盡可能引用角色背景..."
                className={taCls} />
            </Field>

            {/* NPCs */}
            <div>
              <label className="block text-sm text-slate-400 mb-2">NPC</label>
              <NpcRosterEditor
                npcs={npcs}
                onChange={setNpcs}
                makeEmpty={emptyNpc}
                itemOptions={locNodes.flatMap((n) => n.evidence ?? []).filter((e) => e.id).map((e) => ({ id: e.id, name: e.name }))}
                objectiveOptions={objectiveOptions(objectives)}
                nodeOptions={locNodes.filter((n) => n.id).map((n) => ({ id: n.id, name: n.name }))}
                tagOptions={Array.from(new Set(locNodes.flatMap((n) => n.evidence ?? []).flatMap((e) => e.tags ?? []))).filter(Boolean)}
              />
            </div>

            {/* Location unlock graph */}
            <div id="story-map" tabIndex={-1} className="scroll-mt-24">
              <label className="flex items-center gap-1.5 text-sm text-slate-400 mb-1"><Map size={14} strokeWidth={2} /> 地點系統（選填）</label>
              <p className="text-xs text-slate-500 mb-2">設定遊戲中的地點、線索證物、解鎖條件與 NPC 出沒。搜索成功時可向玩家揭示圖片／文字。留空則由 AI 主持人依故事自由處理場景。</p>
              <LocationGraphEditor
                openPlace={storyPlace}
                nodes={locNodes}
                onChange={setLocNodes}
                containers={locContainers}
                onContainersChange={setLocContainers}
                edges={locEdges}
                onEdgesChange={setLocEdges}
                travelMode={locTravelMode}
                onTravelModeChange={setLocTravelMode}
                npcPlacements={locNpcPlacements}
                onNpcPlacementsChange={setLocNpcPlacements}
                npcEncounters={locNpcEncounters}
                onNpcEncountersChange={setLocNpcEncounters}
                npcOptions={npcs.filter((n) => n.name).map((n) => ({ id: n.id, name: n.name }))}
                objectiveOptions={objectiveOptions(objectives)}
              />
            </div>

            {/* Multi-endings */}
            <div>
              <label className="flex items-center gap-1.5 text-sm text-slate-400 mb-2"><Theater size={14} strokeWidth={2} /> 多重結局（選填）</label>
              <EndingsEditor
                endings={endings}
                onChange={setEndings}
                npcOptions={npcs.filter((n) => n.name).map((n) => ({ id: n.id, name: n.name }))}
                nodeOptions={locNodes.filter((n) => n.id).map((n) => ({ id: n.id, name: n.name }))}
                itemOptions={locNodes.flatMap((n) => n.evidence ?? []).filter((e) => e.id).map((e) => ({ id: e.id, name: e.name }))}
                tagOptions={Array.from(new Set(locNodes.flatMap((n) => n.evidence ?? []).flatMap((e) => e.tags ?? []))).filter(Boolean)}
                objectiveOptions={objectiveOptions(objectives)}
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex gap-3 mt-6">
        <button onClick={() => handleSave("draft")} disabled={saving}
          className="flex-1 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white py-2.5 rounded-lg font-medium">
          {saving ? "儲存中..." : "儲存為草稿"}
        </button>
        <button onClick={() => handleSave("draft", true)} disabled={saving}
          className="flex-1 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-white py-2.5 rounded-lg font-medium">
          {saving ? "送審中..." : "送出審核"}
        </button>
      </div>
    </div>
  );
}
