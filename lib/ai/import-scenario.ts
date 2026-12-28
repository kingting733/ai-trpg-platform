// Server-side only. Analyzes a story document and returns structured scenario
// fields to PRE-FILL the creation form. It never saves or publishes anything.

import type { LocationEntry, NpcEntry, NpcKnowledge } from "@/lib/ai/gm";
import { newNpcId } from "@/lib/game/npc";
import { coerceLocationGraph, type LocationGraph } from "@/lib/game/locations";
import { coerceEndings, type ScenarioEnding } from "@/lib/game/endings";
import { coerceScenarioObjectives, type ScenarioObjective } from "@/lib/game/objectives-def";
// import-report only imports TYPES from this module, so the cycle is erased at
// compile time and there is no runtime circular dependency.
import { buildImportReport, type ImportReport } from "@/lib/ai/import-report";
import { thinkingFragment } from "@/lib/ai/settings";

export const IMPORT_GENRES = ["Fantasy", "Cyberpunk", "Horror", "Sci-Fi", "Mystery", "Historical", "Other"];
export const IMPORT_DIFFICULTIES = ["Story", "Normal", "Hard", "Nightmare"];

/** The shape returned to the client to pre-fill the form. Matches the form fields. */
export interface ImportedScenario {
  title: string;
  genre: string;
  difficulty: string;
  description: string;
  objective: string;
  max_players: number;
  estimated_play_time: number | null;
  tags: string[];
  opening_scene: string | null;
  locations: LocationEntry[];
  npcs: NpcEntry[];
  /** Structured objectives (present when importing this platform's own JSON). */
  objectives: ScenarioObjective[];
  /** Explicit victory conditions any ONE player can complete — numbered list. */
  winning_targets: string | null;
  /** Goals EVERY surviving player must complete individually — numbered list. */
  each_player_targets: string | null;
  /** Events that should END the game in failure — numbered list. */
  failure_conditions: string | null;
  /** Integer round number after which game auto-fails, or null. */
  failure_turn_limit: number | null;
  ending_conditions: string | null;
  gm_notes: string | null;
  /** Optional server-authoritative location unlock graph. */
  location_graph: LocationGraph | null;
  /** Named endings with pure-code trigger conditions and AI epilogue directives. */
  endings: ScenarioEnding[];
  /** BCP-47 language tag auto-detected from the source document. */
  language: string;
}

const VALID_LANGUAGES = ["zh-TW", "zh-CN", "en", "ja", "ko", "fr", "de", "es"];

function normalizeLanguage(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  // Accept exact matches or common aliases
  if (VALID_LANGUAGES.includes(s)) return s;
  const lower = s.toLowerCase();
  if (lower.startsWith("zh-tw") || lower === "traditional chinese" || lower === "繁體中文") return "zh-TW";
  if (lower.startsWith("zh-cn") || lower === "simplified chinese" || lower === "简体中文") return "zh-CN";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "ja" || lower.startsWith("ja-") || lower === "japanese") return "ja";
  if (lower === "ko" || lower.startsWith("ko-") || lower === "korean") return "ko";
  return "zh-TW"; // safe default
}

// Keep document size sane for token/cost limits. Long modules are read from the
// top; raised high enough that most full modules (including their endings) fit
// rather than being front-truncated, which previously lost the climax/endings.
const MAX_DOC_CHARS = 48000;

// Ceiling for the full raw source we KEEP (separate from the summarization
// budget above). This is injected into the GM's cached system prefix at play
// time, so it can be larger than MAX_DOC_CHARS — but cap it to protect the
// model's context window. ~100k chars ≈ ~30-40k tokens. Tunable via env.
const SOURCE_DOC_MAX_CHARS = Number(process.env.AI_SOURCE_DOC_MAX_CHARS) || 100000;

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function asNullableString(v: unknown): string | null {
  const s = asString(v);
  return s ? s : null;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean)
    .slice(0, 25);
}

function asInt(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : def;
}

function normalizeLocations(v: unknown): LocationEntry[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === "object" && typeof x.name === "string" && x.name.trim())
    .map((x: any) => ({
      name: asString(x.name),
      clues: asString(x.clues),
      items: asString(x.items),
    }))
    .slice(0, 15);
}

/** Coerce an NPC's gated knowledge base (topic → info, with an optional unlock
 *  gate). Accepts `info` (canonical) or `content` (a common LLM synonym), so an
 *  imported knowledge base isn't silently lost to a field-name mismatch. */
function normalizeNpcKnowledge(v: unknown): NpcKnowledge[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .filter((k) => k && typeof k === "object")
    .map((k: any): NpcKnowledge => ({
      id: typeof k.id === "string" && k.id.trim() ? k.id.trim() : newNpcId(),
      topic: asString(k.topic),
      info: asString(k.info) || asString(k.content),
      when: coerceUnlockGrammar(k.when),
    }))
    .filter((k) => k.topic && k.info)
    .slice(0, 20);
  return out.length ? out : undefined;
}

/** The shared string[][] unlock grammar (any-of groups of all-of terms). */
function coerceUnlockGrammar(v: unknown): string[][] {
  if (!Array.isArray(v)) return [];
  return v
    .map((g) =>
      Array.isArray(g)
        ? g.map(asString).filter(Boolean)
        : typeof g === "string" && g.trim()
        ? [g.trim()]
        : []
    )
    .filter((g) => g.length > 0);
}

function normalizeNpcs(v: unknown): NpcEntry[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === "object" && typeof x.name === "string" && x.name.trim())
    .map((x: any) => {
      const disposition =
        x.disposition === "hostile" || x.disposition === "friendly" || x.disposition === "neutral"
          ? x.disposition
          : undefined;
      const knowledge = normalizeNpcKnowledge(x.knowledge);
      return {
        id: typeof x.id === "string" && x.id.trim() ? x.id.trim() : newNpcId(),
        name: asString(x.name),
        hp: asInt(x.hp, 10),
        mp: asInt(x.mp, 5),
        str: asInt(x.str, 50),
        con: asInt(x.con, 50),
        siz: asInt(x.siz, 50),
        dex: asInt(x.dex, 50),
        app: asInt(x.app, 50),
        int: asInt(x.int, 50),
        pow: asInt(x.pow, 50),
        edu: asInt(x.edu, 50),
        luck: asInt(x.luck, 50),
        personality: asString(x.personality),
        goal: asString(x.goal),
        // Behavioural fields — previously dropped on import, which silently
        // discarded the whole NPC-knowledge system and every combat stance.
        ...(disposition ? { disposition } : {}),
        ...(x.chase === "once" || x.chase === "always" ? { chase: x.chase } : {}),
        ...(x.social_immune === true ? { social_immune: true } : {}),
        ...(x.armed === true ? { armed: true } : {}),
        ...(knowledge ? { knowledge } : {}),
      };
    })
    .slice(0, 20);
}

function normalizeEndings(v: unknown): ScenarioEnding[] {
  return coerceEndings(v);
}

function normalizeFailureTurnLimit(v: unknown): number | null {
  if (v == null) return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Coerce/clamp the AI output into a valid, editable ImportedScenario. */
export function normalizeImported(raw: any): ImportedScenario {
  const genreRaw = asString(raw?.genre);
  const genre = IMPORT_GENRES.find((g) => g.toLowerCase() === genreRaw.toLowerCase()) ?? "Other";

  const diffRaw = asString(raw?.difficulty);
  const difficulty = IMPORT_DIFFICULTIES.find((d) => d.toLowerCase() === diffRaw.toLowerCase()) ?? "Normal";

  let maxPlayers = Number(raw?.max_players);
  if (!Number.isFinite(maxPlayers)) maxPlayers = 4;
  maxPlayers = Math.min(6, Math.max(1, Math.round(maxPlayers)));

  let ept: number | null = Number(raw?.estimated_play_time);
  if (!Number.isFinite(ept) || ept <= 0) ept = null;
  else ept = Math.min(600, Math.round(ept));

  const tags = asStringArray(raw?.tags)
    .map((t) => t.toLowerCase().replace(/^#/, ""))
    .slice(0, 8);

  return {
    title: asString(raw?.title) || "Imported Scenario",
    genre,
    difficulty,
    description: asString(raw?.description),
    objective: asString(raw?.objective),
    max_players: maxPlayers,
    estimated_play_time: ept,
    tags,
    opening_scene: asNullableString(raw?.opening_scene),
    locations: normalizeLocations(raw?.locations),
    npcs: normalizeNpcs(raw?.npcs),
    objectives: coerceScenarioObjectives(raw?.objectives),
    winning_targets: asNullableString(raw?.winning_targets),
    each_player_targets: asNullableString(raw?.each_player_targets),
    failure_conditions: asNullableString(raw?.failure_conditions),
    failure_turn_limit: normalizeFailureTurnLimit(raw?.failure_turn_limit),
    ending_conditions: asNullableString(raw?.ending_conditions),
    gm_notes: asNullableString(raw?.gm_notes),
    location_graph: coerceLocationGraph(raw?.location_graph),
    endings: normalizeEndings(raw?.endings),
    language: normalizeLanguage(raw?.language),
  };
}

function buildPrompt(): string {
  return `You are a scenario-design assistant for a multiplayer TRPG text-adventure platform.
Analyze the uploaded story / game module and return a JSON object that will pre-fill a scenario creation form. The output must contain ENOUGH PLAYABLE DETAIL for an AI Game Master to actually RUN this adventure end to end — it is NOT a book report. Preserve the module's depth; do not collapse it into a summary.

OUTPUT FORMAT: Return ONLY a raw JSON object. No markdown fences, no code blocks, no commentary before or after. Start your response with { and end with }.

LANGUAGE: Detect the document's language and write ALL text fields in that same language (do not translate). Set "language" to "zh-TW" for Traditional Chinese, "zh-CN" for Simplified Chinese, "en" for English, "ja" for Japanese, "ko" for Korean.

DEPTH REQUIREMENTS — the most important part. For these fields, PRESERVE the source's detail instead of summarizing it away:
- locations: array of objects {"name": "...", "clues": "...", "items": "..."}. For each location give a vivid description in the name field, what clues can be discovered there in clues, and what items can be found in items.
- npcs: array of objects {"name": "...", "hp": 10, "mp": 5, "str": 50, "con": 50, "siz": 50, "dex": 50, "app": 50, "int": 50, "pow": 50, "edu": 50, "luck": 50, "personality": "...", "goal": "..."}. ONE rich entry per important NPC. Set stats based on the character's described capabilities — default all stats to 50 if not given. personality: their role, how they speak/behave. goal: their motivation, what they want, what secret they hide.
- winning_targets: ALL victory goals, as a numbered list (e.g. "1. 取回聖石並逃出神廟\n2. 消滅守門者"). Every goal is team-wide (any one player completing it counts for the party) — if the source says "each player must…", still list it here once. Do NOT include failure conditions here. null if none.
- failure_conditions: events that should END the adventure in DEFEAT (e.g. "聖石被敵人奪走", "神廟在隊伍逃出前坍塌"), as a numbered list. null if none.
- failure_turn_limit: if the story specifies a time limit in rounds/turns (e.g. "players have 20 rounds"), extract the integer here; otherwise null.
- ending_conditions: any remaining ending nuance/branch notes not captured above, or null.
- endings: array of named endings (see below). Leave [] if no distinct named endings exist.
- gm_notes: anything else needed to run it well (foreshadowing, optional content, scaling, adjudication tips, secret mechanics, pacing).

Required JSON keys:
- language: BCP-47 tag (zh-TW, zh-CN, en, ja, ko)
- title: scenario name
- genre: exactly one of [${IMPORT_GENRES.join(", ")}]
- difficulty: exactly one of [${IMPORT_DIFFICULTIES.join(", ")}]
- description: 1-3 sentence PLAYER-FACING summary (no spoilers)
- objective: what players must do to win
- max_players: integer 1-6
- estimated_play_time: integer minutes or null
- tags: array of 3-6 short strings
- opening_scene: vivid opening narration or null
- locations: array of location objects {name, clues, items}
- npcs: array of NPC objects {name, hp, mp, str, con, siz, dex, app, int, pow, edu, luck, personality, goal}
- winning_targets: numbered list of team victory goals, or null
- failure_conditions: numbered list of events that end the game in defeat, or null
- failure_turn_limit: integer round limit that triggers auto-failure, or null
- ending_conditions: remaining ending notes, or null
- endings: array of named-ending objects — [] if none. Each object:
  {"id":"snake_case_id","name":"結局名稱","type":"victory"|"failure"|"neutral","condition":[["term1","term2"]],"description":"AI epilogue directive","priority":0}
  condition is an array-of-arrays (OR of ANDs) using terms: visit:nodeId, item:evidenceId, count:tag:N, round:N, after:nodeId:N, npc_dead:name, npc_alive:name, objective:id. Extract as many named endings as the document describes.
- gm_notes: extra GM guidance or null

Notes:
- title, genre, difficulty, description, objective must ALWAYS be filled (infer if vague).
- genre and difficulty must be exact English enum values from the lists above (they are system enums, not display text).
- description is shown to players browsing — keep it spoiler-free; put all secrets, twists, and mechanics in the GM-only fields above.
- Use [] for empty arrays and null for missing text fields. Do not invent content the document does not support, but DO preserve every piece of playable detail it provides.
- Be thorough, but ensure the JSON is COMPLETE and valid (every brace and bracket closed).`;
}

// Max output tokens for the deep extraction. Lower this (via AI_IMPORT_MAX_TOKENS)
// if imports time out on a lower serverless tier.
const IMPORT_MAX_TOKENS = Number(process.env.AI_IMPORT_MAX_TOKENS) || 8000;

// Abort the AI call before the serverless function itself is killed, so we can
// return a clean JSON error instead of the platform's HTML error page (which
// made the client throw "Unexpected token ... is not valid JSON"). Keep this a
// bit under the route's maxDuration.
const IMPORT_TIMEOUT_MS = Number(process.env.AI_IMPORT_TIMEOUT_MS) || 110000;

async function callAI(system: string, user: string): Promise<string> {
  const provider = process.env.AI_PROVIDER ?? "deepseek";
  // AI_IMPORT_MODEL overrides the default model for scenario imports only.
  // Use this to point imports at a more capable (pro/full) model while keeping
  // the rest of the game on a faster/cheaper flash model.
  const model = process.env.AI_IMPORT_MODEL ?? process.env.AI_MODEL ?? "deepseek-chat";
  const apiKey = process.env.AI_API_KEY;

  if (!apiKey) {
    throw new Error("AI is not configured. Set AI_PROVIDER, AI_MODEL, and AI_API_KEY in the server environment.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMPORT_TIMEOUT_MS);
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
          max_tokens: IMPORT_MAX_TOKENS,
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`AI request failed (${res.status}).`);
      const data = await res.json();
      return data.content?.[0]?.text?.trim() ?? "";
    }

    const baseUrl = provider === "deepseek" ? "https://api.deepseek.com" : "https://api.openai.com";
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        max_tokens: IMPORT_MAX_TOKENS,
        temperature: 0.4,
        // This call must fit a large structured JSON object inside
        // IMPORT_MAX_TOKENS; hidden thinking tokens compete with that same
        // budget and can truncate the JSON on long documents. Off by default,
        // admin-toggleable at /admin.
        ...(await thinkingFragment("import_scenario", provider)),
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`AI request failed (${res.status}).`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() ?? "";
  } catch (e: any) {
    if (e?.name === "AbortError") {
      throw new Error(
        "AI 分析逾時：文件太長，請縮短文件或分段匯入後再試。（可調整 AI_IMPORT_MODEL 為較快的模型，或縮短文件長度）"
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function extractFirstJSON(s: string): string {
  // Strip markdown code fences
  s = s.replace(/^```(?:json)?\s*/im, "").replace(/```\s*$/im, "").trim();

  // Find outermost { ... } using bracket matching
  const start = s.indexOf("{");
  if (start === -1) return s;
  let depth = 0;
  let inString = false; // a brace inside text (「請按 } 鍵」) closes nothing
  for (let i = start; i < s.length; i++) {
    if (inString) {
      if (s[i] === "\\") i++;
      else if (s[i] === '"') inString = false;
      continue;
    }
    if (s[i] === '"') inString = true;
    else if (s[i] === "{") depth++;
    else if (s[i] === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  // Unmatched — return from start to end
  return s.slice(start);
}

/** True if the parsed object is already a scenario JSON (e.g. generated by an
 *  external AI following our format spec) rather than a prose story document. */
function looksLikeScenarioJSON(parsed: any): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  if (typeof parsed.title !== "string" || !parsed.title.trim()) return false;
  const signals = ["genre", "difficulty", "objective", "opening_scene", "locations", "npcs", "full_story", "winning_targets"];
  return signals.filter((k) => k in parsed).length >= 3;
}

/** Analyze raw document text and return validated, editable scenario fields.
 *  `report` is present only on the JSON fast path, where we can diff what the
 *  author's LLM emitted against what the platform actually kept. */
export async function analyzeScenarioDocument(
  text: string
): Promise<{
  scenario: ImportedScenario;
  truncated: boolean;
  sourceDocument: string;
  viaJson?: boolean;
  report?: ImportReport;
}> {
  // FAST PATH — the document is already scenario JSON (hand-written or generated
  // by another AI following our format). Import it directly: no AI call, no
  // reinterpretation, and source_document becomes the clean full_story prose
  // instead of a raw JSON blob.
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || /^```(?:json)?\s*\{/i.test(trimmed)) {
    try {
      const parsed = JSON.parse(extractFirstJSON(trimmed));
      if (looksLikeScenarioJSON(parsed)) {
        const fullStory = typeof parsed.full_story === "string" ? parsed.full_story.trim() : "";
        const scenario = normalizeImported(parsed);
        return {
          scenario,
          truncated: false,
          sourceDocument: (fullStory || text).slice(0, SOURCE_DOC_MAX_CHARS),
          viaJson: true,
          // Never let coercion silently eat authored content: tell the creator
          // exactly what survived, what was dropped, and what looks wrong.
          report: buildImportReport(parsed, scenario),
        };
      }
    } catch {
      // Not valid JSON after all — fall through to the AI analysis below.
    }
  }

  const truncated = text.length > MAX_DOC_CHARS;
  const doc = truncated ? text.slice(0, MAX_DOC_CHARS) : text;

  // Keep the full raw text (up to a generous ceiling) so the GM can reference
  // the WHOLE module at play time, not just the summary. This is stored on the
  // scenario and injected into the GM's cached system prefix.
  const sourceDocument = text.slice(0, SOURCE_DOC_MAX_CHARS);

  const system = buildPrompt();
  const user = `STORY DOCUMENT:\n"""\n${doc}\n"""`;

  const raw = await callAI(system, user);
  const extracted = extractFirstJSON(raw);

  let parsed: any;
  try {
    parsed = JSON.parse(extracted);
  } catch {
    // Log the actual AI output server-side to aid debugging. A common cause now
    // is the deep extraction exceeding the output token budget and truncating
    // the JSON mid-object.
    console.error(
      "[import-scenario] JSON parse failed.",
      `raw length=${raw.length}.`,
      "Tail (last 300 chars):",
      raw.slice(-300)
    );
    throw new Error(
      "The AI could not produce a structured scenario from this document. " +
      "Try a clearer story document, or fill the form manually."
    );
  }

  return { scenario: normalizeImported(parsed), truncated, sourceDocument };
}
