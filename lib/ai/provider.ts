// Which AI company answers an in-game call, and the request fields it accepts.
//
// The default comes from the AI_* env vars (DeepSeek). An admin can switch the
// in-game calls to GPT-6 Luna at /admin; the choice is stored per site
// (production / test) because both sites share one database. Scenario import
// and the daily generator are NOT covered — they keep their own env settings.

import { getAiStatus, thinkingFragment, type AiCallSite } from "@/lib/ai/settings";

export const LUNA_MODEL = "gpt-6-luna";

export interface AiTarget {
  provider: string;
  model: string;
  apiKey: string | undefined;
  /** No trailing slash and no /v1. Unused when provider is "anthropic". */
  baseUrl: string;
  isLuna: boolean;
}

const cleanBase = (url: string | undefined) =>
  url?.trim().replace(/\/+$/, "").replace(/\/v1$/i, "") || undefined;

/** Never the key itself — only whether one is set. */
export function hasLunaKey(): boolean {
  return !!process.env.OPENAI_API_KEY?.trim();
}

export function lunaTarget(): AiTarget {
  return {
    provider: "openai",
    model: LUNA_MODEL,
    apiKey: process.env.OPENAI_API_KEY?.trim(),
    baseUrl: cleanBase(process.env.OPENAI_BASE_URL) ?? "https://api.openai.com",
    isLuna: true,
  };
}

/** Storytelling calls use AI_MODEL; short classification calls prefer AI_CLASSIFY_MODEL. */
function defaultTarget(site: AiCallSite): AiTarget {
  const provider = process.env.AI_PROVIDER ?? "deepseek";
  const model = site === "gm" || site === "ending_narration"
    ? process.env.AI_MODEL ?? "deepseek-chat"
    : process.env.AI_CLASSIFY_MODEL ?? process.env.AI_MODEL ?? "deepseek-v4-flash";
  return {
    provider,
    model,
    apiKey: process.env.AI_API_KEY,
    baseUrl: cleanBase(process.env.AI_BASE_URL)
      ?? (provider === "deepseek" ? "https://api.deepseek.com" : "https://api.openai.com"),
    isLuna: false,
  };
}

/** Resolve the AI for one in-game call. Never throws. */
export async function resolveAI(site: AiCallSite): Promise<AiTarget> {
  const { model } = await getAiStatus();
  if (model !== "luna") return defaultTarget(site);
  if (!hasLunaKey()) {
    console.warn(`[ai:provider] GPT-6 Luna is selected but OPENAI_API_KEY is not set — using the default AI for "${site}".`);
    return defaultTarget(site);
  }
  return lunaTarget();
}

/**
 * The model-dependent part of a chat/completions body.
 *
 * Luna rejects `max_tokens`, and it reasons at "medium" unless told otherwise —
 * which would bill hidden tokens, eat the output budget, and make `temperature`
 * a 400. So reasoning is always "none" for it; the /admin thinking switches are
 * DeepSeek-only.
 */
export async function chatParams(
  ai: AiTarget,
  site: AiCallSite,
  maxTokens: number,
  temperature: number,
): Promise<Record<string, unknown>> {
  if (ai.isLuna) {
    return { model: ai.model, max_completion_tokens: maxTokens, temperature, reasoning_effort: "none" };
  }
  return { model: ai.model, max_tokens: maxTokens, temperature, ...(await thinkingFragment(site, ai.provider)) };
}

/** One tiny real request, so a bad key is caught when switching and not mid-game.
 *  Returns null when Luna answered, otherwise a message for the admin. */
export async function testLuna(): Promise<string | null> {
  if (!hasLunaKey()) {
    return "還沒設定 OpenAI 的 API 金鑰。請先在 Vercel 加入環境變數 OPENAI_API_KEY，重新部署後再試。";
  }
  const ai = lunaTarget();
  try {
    const res = await fetch(`${ai.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ai.apiKey}` },
      body: JSON.stringify({
        messages: [{ role: "user", content: "只回答一個字：好" }],
        ...(await chatParams(ai, "gm", 16, 0.8)),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.choices?.[0]?.message?.content?.trim()) return null;
    // The provider's own message can quote part of the key, so log only its code.
    const code = data?.error?.code ?? null;
    console.error(`[ai:provider] Luna test failed: HTTP ${res.status} code=${code}`);
    if (res.status === 401) return "OpenAI 不接受這把金鑰。請檢查 Vercel 的 OPENAI_API_KEY 是否正確。";
    // Money problems also arrive as 429, and waiting never fixes those.
    if (code === "credit_balance_exhausted" || code === "insufficient_quota") {
      return "OpenAI 帳戶沒有餘額。請先到 OpenAI API 儲值（ChatGPT 月費不包含這個）。";
    }
    if (typeof code === "string" && /_(spend|usage)_limit_exceeded$/.test(code)) {
      return "已達到 OpenAI 帳戶、專案或金鑰的用量上限。請到 OpenAI 的 Limits 頁面檢查。";
    }
    if (res.status === 429) return "OpenAI 目前限制了呼叫次數，請稍後再試。";
    return `GPT-6 Luna 沒有正常回答（${res.status}${code ? `，${code}` : ""}），所以沒有切換。`;
  } catch (err) {
    console.error("[ai:provider] Luna test threw:", err instanceof Error ? err.message : err);
    return "連不上 OpenAI，所以沒有切換。請稍後再試。";
  }
}
