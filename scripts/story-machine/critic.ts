// Reading the critic's answer — one reader for the CLI, the live page and the
// history view, so they cannot disagree about what "passed" means.
//
// The critic is an LLM behind a command line: it can crash, run out of quota,
// answer with nothing, or answer in prose. All of those used to be read as "no
// findings" and the scenario got its green tick unreviewed. Silence is not
// approval: anything but a well-formed verdict sets `problem`, and a verdict
// with a problem never passes.

import { extractFirstJSON } from "@/lib/ai/import-scenario";

export interface CriticVerdict {
  blocking: any[];
  suggestions: any[];
  /** Why this is not a usable review (zh-TW, shown to the user); null = fine. */
  problem: string | null;
}

export function readCritic(raw: string): CriticVerdict {
  const fail = (problem: string): CriticVerdict => ({ blocking: [], suggestions: [], problem });
  const text = (raw ?? "").trim();
  if (!text) return fail("評審沒有回應（指令失敗、額度用完，或輸出是空的）。");
  let j: any;
  try {
    j = JSON.parse(extractFirstJSON(text));
  } catch {
    return fail("評審的回答不是合法的 JSON，讀不出結論。");
  }
  if (!j || typeof j !== "object" || !Array.isArray(j.blocking)) {
    return fail("評審的回答缺少 blocking 清單，讀不出結論。");
  }
  return { blocking: j.blocking, suggestions: Array.isArray(j.suggestions) ? j.suggestions : [], problem: null };
}

/** The gate. The only place that decides whether a round passed. */
export function roundPasses(reportOk: boolean, critic: CriticVerdict): boolean {
  return reportOk && critic.problem === null && critic.blocking.length === 0;
}
