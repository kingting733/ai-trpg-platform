/**
 * Cheap single-call summary — compresses older story log entries into 2 sentences.
 * Called at round boundaries so the per-turn user message stays constant-size
 * regardless of how long the game has been running.
 */

import { chatParams, resolveAI } from "@/lib/ai/provider";

export interface LedgerEntry {
  turn: number;
  /** clue | npc_met | item | death | san_break | objective | event */
  type: string;
  character: string;
  fact: string;
}

export async function refreshStorySummary(
  currentSummary: string | null,
  ledger: LedgerEntry[],
  recentLog: string[],
  scenarioTitle: string,
  language: string | null | undefined,
): Promise<string> {
  const ai = await resolveAI("summarize");
  const { apiKey, baseUrl } = ai;
  if (!apiKey) return currentSummary ?? "";

  const langNote = language && language !== "auto"
    ? `Reply in the same language as the scenario (${language}).`
    : "Reply in the same language as the log entries.";

  const ledgerText = ledger.length
    ? `KEY FACTS LEDGER:\n${ledger.map((e) => `[Turn ${e.turn}] ${e.character}: ${e.fact}`).join("\n")}`
    : "KEY FACTS LEDGER: (none yet)";

  const logText = recentLog.length
    ? `RECENT LOG:\n${recentLog.join("\n")}`
    : "";

  const prevNote = currentSummary
    ? `PREVIOUS SUMMARY (build on this, don't repeat it verbatim):\n${currentSummary}`
    : "";

  const prompt = `You are a TRPG story archivist writing a GM briefing for "${scenarioTitle}". Produce a SHORT structured brief in 4 lines (no headers, just the 4 lines) so the GM can instantly know the story state. ${langNote}

Format — 4 lines exactly:
SITUATION: [1 sentence — where the party is and what they are currently doing]
DISCOVERED: [key clues, items, or facts already found — list up to 4, or "none yet"]
UNRESOLVED: [the most important 1-2 threads still open — what the party hasn't found or figured out yet]
THREAT: [current danger level and any active threats — or "none yet"]

${prevNote}

${ledgerText}

${logText}

Respond with ONLY the 4 lines above, no extra text.`;

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        messages: [{ role: "user", content: prompt }],
        // 220 leaves ~no room for hidden thinking tokens. Admin-toggleable at /admin.
        ...(await chatParams(ai, "summarize", 220, 0.3)),
      }),
    });
    if (!res.ok) {
      console.error(`[summarize] HTTP ${res.status} (model=${ai.model}) — keeping the previous summary.`);
      return currentSummary ?? "";
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() ?? currentSummary ?? "";
  } catch (err) {
    console.error(`[summarize] failed (model=${ai.model}) — keeping the previous summary:`, err instanceof Error ? err.message : err);
    return currentSummary ?? "";
  }
}
