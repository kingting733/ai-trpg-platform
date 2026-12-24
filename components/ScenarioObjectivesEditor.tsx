"use client";
import { Bot, Cpu, Flag, ShieldCheck } from "lucide-react";
import { type ObjectiveJudge, type ScenarioObjective, emptyObjective, objectiveOptions } from "@/lib/game/objectives-def";
import { goalJudge } from "@/lib/game/objective-rules";
import { ConditionBuilder, type Option } from "./ConditionBuilder";

// Structured editor for a scenario's objectives (the old 通關條件 free-text
// boxes). Each objective is a discrete, checkable goal with a STABLE id — the
// id never shows to the creator (friendly text is the label everywhere), and it
// never shifts when goals are reordered, so multi-ending / location-unlock
// references that point at "objective:<id>" stay valid. Every objective is
// team-wide: any one player completing it counts for the whole party.

const inputCls =
  "w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-zinc-500";

const judges: { id: ObjectiveJudge; label: string; Icon: typeof Bot; help: string }[] = [
  { id: "ai", label: "由 AI 判斷", Icon: Bot, help: "AI 讀這回合的故事，判斷有沒有做到。" },
  { id: "gate", label: "程式先把關", Icon: ShieldCheck, help: "條件符合後，才讓 AI 判斷有沒有做到。例：要在「東北角」而且已取得「香」，才可能完成上香。" },
  { id: "auto", label: "程式自動判定", Icon: Cpu, help: "條件達成就算完成，不問 AI。適合「取得某件證物」「到達某個地點」。" },
  { id: "keep", label: "必須維持到最後", Icon: Flag, help: "故事結束的那一刻才檢查，中途做不到就不算完成。適合「讓阿明活著」。只有結局會用到。" },
];

/**
 * The writing rules, right where objectives get written. Mirrors
 * docs/creator-guide/objectives.md; the long form explains WHY (how the
 * per-turn judge reads narration), this is the checklist.
 */
function ObjectiveWritingTips() {
  return (
    <details className="group border border-slate-700 rounded-lg bg-slate-900/40 text-xs text-slate-400">
      <summary className="cursor-pointer select-none px-3 py-2 text-slate-300 hover:text-white">
        怎麼寫目標才會被正確判定？（點開看 5 條規則）
      </summary>
      <div className="px-3 pb-3 flex flex-col gap-2">
        <p>
          每回合有一個裁判 AI 只讀「玩家的行動」和「主持人寫的敘事」，判斷目標有沒有<strong className="text-slate-200">在這回合真的發生</strong>。
          所以：<strong className="text-slate-200">一條目標 = 一件主持人會明寫出來的事。</strong>寫完問自己：「完成那回合，GM 會寫出哪一句話？」
        </p>
        <ol className="list-decimal pl-5 flex flex-col gap-1">
          <li><strong className="text-slate-200">寫事件，不寫決定或狀態。</strong>✗ 與達米恩談成合作 → ✓ 達米恩親口答應把下一批威士忌交給隊伍運送</li>
          <li><strong className="text-slate-200">一條只放一件事。</strong>有先後就拆開；有「或」就放進括號：「取得農場控制權（合作或武力）」</li>
          <li><strong className="text-slate-200">用劇本裡的正式名字。</strong>NPC、證物、地點的寫法要和其他欄位一字不差</li>
          <li><strong className="text-slate-200">多步驟可以，但每步都要具體。</strong>「四個角落各放一撮米」可以，裁判會記進度；能拆就拆</li>
          <li><strong className="text-slate-200">系統本來就知道的事，不要交給裁判。</strong>拿到證物、到過地點，請改成「程式自動判定」，或直接寫在結局條件裡。某人要活著，請選「必須維持到最後」</li>
        </ol>
        <p className="text-slate-500">
          所有目標都是全隊共有（任一人做到即算）。「讓某人活著」這類要一直維持的事，請選「必須維持到最後」。玩家看不到目標文字。
        </p>
      </div>
    </details>
  );
}

export function ScenarioObjectivesEditor({
  objectives,
  onChange,
  nodeOptions = [],
  regionOptions = [],
  itemOptions = [],
  tagOptions = [],
  npcOptions = [],
}: {
  objectives: ScenarioObjective[];
  onChange: (next: ScenarioObjective[]) => void;
  nodeOptions?: Option[];
  regionOptions?: Option[];
  itemOptions?: Option[];
  tagOptions?: string[];
  npcOptions?: Option[];
}) {
  function update(i: number, patch: Partial<ScenarioObjective>) {
    const next = [...objectives];
    next[i] = { ...next[i], ...patch };
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-2">
      <ObjectiveWritingTips />
      {objectives.length === 0 && (
        <p className="text-xs text-slate-500">
          尚未設定目標。目標是劇情中可判定「完成 / 未完成」的具體事件，供結局系統與地點解鎖引用。
        </p>
      )}

      {objectives.map((o, i) => (
        <div key={o.id} id={`story-objective-${i}`} tabIndex={-1} className="scroll-mt-24 border border-slate-600 rounded-lg p-3 bg-slate-900/50 flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <span className="text-xs text-slate-500 mt-2.5 w-5 shrink-0">{i + 1}.</span>
            <input
              value={o.text}
              onChange={(e) => update(i, { text: e.target.value })}
              placeholder="例：取回聖石並逃出神廟"
              className={inputCls}
            />
            <button
              type="button"
              onClick={() => onChange(objectives.filter((_, j) => j !== i))}
              className="text-slate-500 hover:text-red-400 text-sm mt-2"
              title="刪除此目標"
            >
              ×
            </button>
          </div>
          <div className="flex items-center gap-4 pl-7 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={o.required}
                onChange={(e) => update(i, { required: e.target.checked })}
                className="accent-zinc-500 w-3.5 h-3.5"
              />
              必要目標（非必要＝加分項）
            </label>
          </div>
          <div className="flex flex-col gap-2 border-t border-slate-700 pt-2 sm:ml-7">
            <p id={`goal-judge-${i}`} className="text-sm text-slate-300">誰來判定完成了？</p>
            <div role="group" aria-labelledby={`goal-judge-${i}`} className="grid gap-2 sm:grid-cols-2">
              {judges.map(({ id, label, Icon }) => {
                const on = (o.judge ?? "ai") === id;
                return <button key={id} type="button" aria-pressed={on}
                  onClick={() => update(i, { judge: id === "ai" ? undefined : id })}
                  className={"inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm " +
                    (on ? "border-gold bg-gold-dim text-gold" : "border-slate-600 text-slate-300 hover:border-gold")}>
                  <Icon size={15} className="shrink-0" />{label}</button>;
              })}
            </div>
            <p className="text-sm text-slate-400">{judges.find((j) => j.id === (o.judge ?? "ai"))!.help}</p>
            {o.judge && <>
              {goalJudge(o) === "ai" && <p className="text-sm text-amber-300">還沒設定{o.judge === "keep" ? "條件" : "地點或條件"}，所以目前仍由 AI 判斷。</p>}
              {o.judge !== "keep" && <label className="flex flex-col gap-1 text-sm text-slate-300">
                玩家要在哪裡
                <select value={o.at ?? ""} onChange={(e) => update(i, { at: e.target.value || undefined })} className={inputCls + " text-sm"}>
                  <option value="">不限地點</option>
                  {!!regionOptions.length && <optgroup label="整個區域">{regionOptions.map((r) => <option key={r.id} value={r.id}>{r.name || r.id}</option>)}</optgroup>}
                  {!!nodeOptions.length && <optgroup label="地點">{nodeOptions.map((n) => <option key={n.id} value={n.id}>{n.name || n.id}</option>)}</optgroup>}
                  {o.at && ![...regionOptions, ...nodeOptions].some((x) => x.id === o.at) && <option value={o.at}>找不到這個地點（{o.at}）</option>}
                </select>
              </label>}
              <div className="flex flex-col gap-1 text-sm text-slate-300">
                {o.judge === "keep" ? "故事結束時要符合的條件" : "還要符合的條件"}
                <ConditionBuilder
                  value={o.when ?? []}
                  onChange={(when) => update(i, { when: when.length ? when : undefined })}
                  nodes={nodeOptions}
                  items={itemOptions}
                  tags={tagOptions}
                  npcs={npcOptions}
                  objectives={objectiveOptions(objectives.filter((_, j) => j !== i))}
                  emptyHint="沒有其他條件"
                />
              </div>
            </>}
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={() => onChange([...objectives, emptyObjective()])}
        className="text-sm text-zinc-100 hover:text-white border border-dashed border-slate-600 hover:border-zinc-400 rounded-lg py-2 transition-colors"
      >
        + 新增目標
      </button>
    </div>
  );
}
