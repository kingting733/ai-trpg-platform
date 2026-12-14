import { extractStructuredJson } from "./structured-json";
// Server-side only. Checks whether a player action + GM narration satisfies
// one of the scenario's ending conditions.

import { thinkingFragment } from "@/lib/ai/settings";

export type EndingType = "best" | "normal" | "bad" | "failure";

export interface EndingResult {
  triggered: boolean;
  type: EndingType | null;
  title: string | null;
  summary: string | null;
}

const NULL_RESULT: EndingResult = { triggered: false, type: null, title: null, summary: null };

const VALID_TYPES: EndingType[] = ["best", "normal", "bad", "failure"];

async function callAI(system: string, user: string): Promise<string> {
  const provider = process.env.AI_PROVIDER ?? "deepseek";
  // Use AI_CLASSIFY_MODEL (fast non-thinking model) — ending detection is a
  // simple yes/no classification and doesn't need a reasoning model.
  const model = process.env.AI_CLASSIFY_MODEL ?? process.env.AI_MODEL ?? "deepseek-v4-flash";
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) {
    console.warn("[detect-ending] missing AI_API_KEY");
    return "{}";
  }

  try {
    if (provider === "anthropic") {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          system,
          messages: [{ role: "user", content: user }],
          max_tokens: 900,
        }),
      });
      if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
      const data = await res.json();
      const content = data.content?.[0]?.text?.trim();
      if (!content) throw new Error("Empty provider content");
      return content;
    }

    const baseOverride = process.env.AI_BASE_URL?.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
    const defaultBase = provider === "deepseek" ? "https://api.deepseek.com" : "https://api.openai.com";
    const baseUrl = baseOverride ?? defaultBase;
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        max_tokens: 900,
        temperature: 0.1,
        // A JSON-classification call — reasoning is off by default and
        // admin-toggleable per call site at /admin (lib/ai/settings.ts).
        ...(await thinkingFragment("detect_ending", provider)),
      }),
    });
    if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("Empty provider content");
    return content;
  } catch (err) {
    console.warn("[detect-ending] using fallback", err);
    return "{}";
  }
}

/**
 * Ask the AI whether the cumulative story so far satisfies a defined ending
 * condition. Evaluates the full recent history, not just the latest action.
 * Returns NULL_RESULT on any error so the game never crashes.
 *
 * Skip calling this if endingConditions is blank — saves a round-trip.
 */
const ENDING_LANGUAGE_LABELS: Record<string, string> = {
  "zh-TW": "Traditional Chinese (繁體中文)",
  "zh-CN": "Simplified Chinese (简体中文)",
  "en": "English",
  "ja": "Japanese (日本語)",
  "ko": "Korean (한국어)",
};

export async function detectEnding(
  endingConditions: string,
  recentLog: string[],
  playerAction: string,
  gmNarration: string,
  language?: string | null
): Promise<EndingResult> {
  if (!endingConditions.trim()) return NULL_RESULT;

  const langLabel = language ? (ENDING_LANGUAGE_LABELS[language] ?? language) : null;
  const langRule = langLabel
    ? `\nLANGUAGE RULE: Write the "title" and "summary" fields in ${langLabel}. Do not use English for these fields unless the scenario language is English.\n`
    : "";

  const system = `You are an ending-condition detector for a multiplayer TRPG text adventure.
${langRule}
SCENARIO ENDING CONDITIONS (defined by the creator):
${endingConditions}

Review the full story history below and determine whether ALL required conditions for an ending have been CUMULATIVELY satisfied — across all players and all turns shown, not just the most recent action.

Rules:
- Endings in multiplayer games are often achieved across multiple turns by different players. Check whether the COMBINED actions in the story history satisfy the condition, not only the last action.
- Only trigger if the condition is clearly and unmistakably satisfied based on the story shown.
- Do NOT trigger on partial progress, foreshadowing, near-misses, or the GM merely mentioning a related concept.
- A failure ending (party wiped, quest failed, time ran out) is also a valid trigger.
- If the conditions are NOT fully met yet, return triggered=false even if players are close.

Return ONLY valid JSON, no markdown, no extra text:
{"triggered":boolean,"type":"best"|"normal"|"bad"|"failure"|null,"title":string|null,"summary":string|null}

Field rules:
- triggered: true only if ALL required ending conditions are clearly met by the cumulative story
- type: "best" = perfect/ideal win, "normal" = standard success, "bad" = pyrrhic/bittersweet success, "failure" = defeat/death/quest failed
- title: 4-7 word ending title written in the scenario language — null if not triggered
- summary: when triggered, a vivid epilogue of about 300 words in flowing prose (written in the scenario language) describing what happens AFTERWARD as a direct consequence of the specific choices and actions the players took — the fate of each character, what becomes of the world/place, and how the loose threads resolve. Ground every beat in the STORY HISTORY shown; do not invent events that contradict it. null if not triggered`;

  // Send up to 12 lines of history (increased from 6 to avoid dropping earlier key actions).
  // The current action is already inside recentLog (saved before this call), so we do NOT
  // add it again as a separate field — that was causing the AI to treat only the current
  // action as relevant and ignore cumulative completion.
  const historyLines = recentLog.slice(-12).join("\n");
  const user = `STORY HISTORY (most recent at the bottom):
${historyLines}

LATEST GM NARRATION (responding to the last player action):
${gmNarration}

Have the ending conditions been cumulatively met?`;

  try {
    const raw = await callAI(system, user);
    const parsed = extractStructuredJson(raw, "object", v => typeof v.triggered === "boolean");
    if (typeof parsed.triggered !== "boolean" || !parsed.triggered) return NULL_RESULT;
    const type: EndingType = VALID_TYPES.find(type => type === parsed.type) ?? "normal";
    return {
      triggered: true,
      type,
      title: typeof parsed.title === "string" && parsed.title.trim()
        ? parsed.title.trim().slice(0, 80)
        : "The Story Ends",
      summary: typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim().slice(0, 4000)
        : null,
    };
  } catch (err) {
    console.warn("[detect-ending] using fallback", err);
    return NULL_RESULT;
  }
}
