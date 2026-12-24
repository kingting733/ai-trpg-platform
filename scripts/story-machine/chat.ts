// Talk the story through before the machine converts it.
//
// A short idea lacks most of what the engine needs, and an AI that fills every
// gap by itself ends up writing its own story. So the author decides, one or
// two questions at a time, and an outline on the side records each decision
// and WHO made it. Only when the author says so is the outline written up as a
// full story; that text then becomes the "original" the conversion is not
// allowed to add to (rubric rule 1).
//
// The model never rewrites the outline. It proposes small operations and the
// code here applies them, so something the author settled cannot silently
// disappear between two messages.

import fs from "node:fs";
import path from "node:path";
import { extractFirstJSON } from "@/lib/ai/import-scenario";

export const SECTIONS = [
  { key: "premise", name: "背景", min: 1, need: "玩家一開始看到的處境，為什麼會來" },
  { key: "truth", name: "真相", min: 1, need: "玩家不知道的事實：到底發生了什麼" },
  { key: "places", name: "地點", min: 4, need: "至少 4 個能去的地方，起點只有一個，其他要寫怎麼打開" },
  { key: "clues", name: "線索", min: 4, need: "至少 4 件：在哪裡、做什麼動作才拿得到" },
  { key: "npcs", name: "人物", min: 2, need: "至少 2 位：想要什麼、什麼條件下才肯說或幫忙、平常在哪" },
  { key: "clock", name: "時間壓力", min: 1, need: "到第幾回合會發生什麼壞事" },
  { key: "goals", name: "目標", min: 2, need: "至少 2 件玩家要做到的具體事件" },
  { key: "endings", name: "結局", min: 2, need: "至少 2 種：什麼條件下發生、之後每個人怎樣" },
] as const;

export type SectionKey = (typeof SECTIONS)[number]["key"];
export type Author = "user" | "ai";
export interface Item { id: string; section: SectionKey; text: string; by: Author; turn: number }
export interface Question { q: string; options: string[] }
export interface Change { op: "add" | "update" | "remove"; section: SectionKey; text: string; by: Author }
export interface Message { role: "user" | "ai"; text: string; questions?: Question[]; changes?: Change[] }

export interface Chat {
  id: string;
  title: string;
  seed: string;
  messages: Message[];
  items: Item[];
  /** Suggestions the author threw out, so the model does not offer them again. */
  rejected: string[];
  nextId: number;
  draft: string;
  /** What the model says it made up while writing the draft. */
  additions: string[];
  /** Earlier drafts, newest last, so an AI rewrite can be undone. */
  drafts: { text: string; additions: string[] }[];
  tokens: number;
  updated: string;
}

const isSection = (v: unknown): v is SectionKey => SECTIONS.some((s) => s.key === v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const MAX_ITEM = 600;
const MAX_ITEMS = 300;
const MAX_OPS = 200;

export function newChat(id: string, seed: string): Chat {
  return {
    id, title: seed.replace(/^[#\s]+/, "").split("\n")[0].slice(0, 30) || "未命名故事", seed,
    messages: [], items: [], rejected: [], nextId: 1, draft: "", additions: [], drafts: [], tokens: 0,
    updated: new Date().toISOString(),
  };
}

// ── outline ───────────────────────────────────────────────────────────────

/** What the engine still lacks. Counted by code: the model saying "ready"
 *  means nothing if there is only one place to go. */
export function coverage(c: Chat) {
  return SECTIONS.map((s) => {
    const have = c.items.filter((i) => i.section === s.key).length;
    return { key: s.key, name: s.name, have, min: s.min, need: s.need, ok: have >= s.min };
  });
}

/** Apply the model's operations. Anything malformed is skipped, never guessed.
 *  Good items that do not fit go into `lost`, so the caller can say so. */
export function applyOps(c: Chat, ops: unknown, turn: number, lost: unknown[] = []): Change[] {
  const changes: Change[] = [];
  if (!Array.isArray(ops)) return changes;
  lost.push(...ops.slice(MAX_OPS));
  for (const o of ops.slice(0, MAX_OPS)) {
    if (!o || typeof o !== "object") continue;
    const by: Author = o.by === "user" ? "user" : "ai";
    const text = str(o.text, MAX_ITEM);
    if (o.op === "add") {
      if (!isSection(o.section) || !text) continue;
      if (c.items.some((i) => i.section === o.section && i.text === text)) continue;
      if (c.items.length >= MAX_ITEMS) { lost.push(o); continue; }
      c.items.push({ id: "i" + c.nextId++, section: o.section, text, by, turn });
      changes.push({ op: "add", section: o.section, text, by });
      continue;
    }
    const item = c.items.find((i) => i.id === o.id);
    if (!item) continue;
    if (o.op === "update") {
      if (!text || (item.text === text && item.by === by)) continue;
      const settled = item.by === "user" && by === "ai";
      // The author's own decision may be reworded only in the author's name.
      if (settled) continue;
      item.text = text; item.by = by; item.turn = turn;
      changes.push({ op: "update", section: item.section, text, by });
    } else if (o.op === "remove") {
      // Same rule: dropping something the author settled needs their say-so.
      if (item.by === "user" && by !== "user") continue;
      c.items = c.items.filter((i) => i !== item);
      changes.push({ op: "remove", section: item.section, text: item.text, by });
    }
  }
  return changes;
}

/** The author editing the outline by hand. */
export function editOutline(c: Chat, e: any): string | null {
  const text = str(e?.text, MAX_ITEM);
  if (e?.op === "add") {
    if (!isSection(e.section) || !text) return "請寫一點內容。";
    if (c.items.length >= MAX_ITEMS) return "大綱已經太長了，請先刪掉一些。";
    c.items.push({ id: "i" + c.nextId++, section: e.section, text, by: "user", turn: -1 });
    return null;
  }
  const item = c.items.find((i) => i.id === e?.id);
  if (!item) return "找不到這一項，請重新整理。";
  if (e.op === "accept") item.by = "user";
  else if (e.op === "edit") {
    if (!text) return "內容不能是空的。";
    item.text = text; item.by = "user";
  } else if (e.op === "remove") {
    c.items = c.items.filter((i) => i !== item);
    c.rejected = [...c.rejected, item.text].slice(-40);
  } else return "不認得的操作。";
  return null;
}

// ── prompts ───────────────────────────────────────────────────────────────

function skillDoc(repo: string, name: string): string {
  return fs.readFileSync(path.join(repo, ".claude/skills/coc-story/references", name), "utf-8");
}

function outlineText(c: Chat, withIds: boolean): string {
  return SECTIONS.map((s) => {
    const rows = c.items.filter((i) => i.section === s.key)
      .map((i) => `- ${withIds ? `[${i.id}] ` : ""}（${i.by === "user" ? "作者決定" : "AI 建議"}）${i.text}`);
    return `【${s.name}】${withIds ? `(section: ${s.key})` : ""}\n${rows.join("\n") || "（空）"}`;
  }).join("\n\n");
}

function gaps(c: Chat): string {
  const g = coverage(c).filter((x) => !x.ok);
  return g.length ? g.map((x) => `- ${x.name}：${x.have}/${x.min}。${x.need}`).join("\n") : "（都有了，可以問作者要不要寫成完整故事）";
}

const HISTORY = 24;

function historyText(c: Chat): string {
  // Older turns can go: whatever they settled is already in the outline.
  return c.messages.slice(-HISTORY).map((m) => {
    const qs = (m.questions ?? []).map((q) => `\n  問：${q.q}${q.options.length ? `（${q.options.join("／")}）` : ""}`).join("");
    return `${m.role === "user" ? "作者" : "你"}：${m.text}${qs}`;
  }).join("\n\n");
}

export function chatPrompt(repo: string, c: Chat, fill: boolean): string {
  return `你是一位跑團劇本的共同作者，正在陪一位作者把一個短短的點子聊成一篇完整的克蘇魯風故事。故事是**他的**，你負責問對問題、給好選項、把他的決定記下來。

【怎麼聊】
- 用繁體中文（台灣用語），像朋友聊天，簡短白話。不要講 JSON、id、引擎、欄位這些字眼。作者用別的語言就跟著他的語言。
- 第一次回覆先用兩三句話說你怎麼理解這個故事、最有意思的地方在哪，再開始問。
- 一次只問 1 到 2 個問題，先問影響最大的（真相是什麼、誰在說謊、玩家要付出什麼代價），再問細節（線索藏哪、門怎麼開）。
- 每題給 2 到 4 個**差別很大**、具體、能直接用的選項，不要給「其他」。選項要貼著他的故事，不要罐頭恐怖梗。
- 他說「你決定」「都可以」就直接替他決定，記成 AI 建議，然後往下走。
- 他的想法在遊戲裡跑不動時，直說為什麼，並給一個保留原意的改法。
- 不要重提他丟掉的東西，也不要自己推翻他決定的事。發現矛盾時問他，不要偷改。

【大綱怎麼記】
大綱只能用 ops 修改，程式會照著套用：
- {"op":"add","section":"places","text":"…","by":"user"}
- {"op":"update","id":"i3","text":"…","by":"user"}
- {"op":"remove","id":"i3","by":"user"}
by 只有兩種：作者親口說的、或作者選了你的選項 → "user"；你補的、你猜的、他說「你決定」的 → "ai"。拿不準就寫 "ai"。
作者一開始就給了完整筆記時，第一次回覆先把筆記裡遊戲用得上的內容全部記進大綱，再問問題。筆記自己有標記的照標記：「已決定」記 "user"，「建議」「未確認」記 "ai"，「還沒決定」不要記，那是你該問的。
作者決定的項目，只有他這次說要改或刪，你才能改（by 寫 "user"），否則程式會擋掉。
他確認了一條 AI 建議時，用 update 把 by 改成 "user"。
一項寫一件事，一到兩句話，寫具體。地點要寫怎麼打開；線索要寫在哪裡、做什麼動作；人物要寫想要什麼、什麼條件下才肯說、平常在哪；結局要寫條件。
同一個人、地方、東西，名字從頭到尾一字不差。

【遊戲能做到什麼——你問問題和給建議時心裡要有數，不要唸給作者聽】
${skillDoc(repo, "engine-constraints.md")}

────────────────────────
【作者最初的點子】
${c.seed}

【目前的大綱】
${outlineText(c, true)}

【作者丟掉的建議，不要再提】
${c.rejected.map((r) => "- " + r).join("\n") || "（沒有）"}

【遊戲還缺的】
${gaps(c)}

【對話】
${historyText(c) || "（剛開始，還沒有對話）"}

────────────────────────
${fill
    ? `作者按了「剩下的你決定」。這一次不要問問題（questions 給空陣列）。把上面【遊戲還缺的】每一項都補到夠，一律記成 "ai"，全部要跟作者已經決定的事一致。reply 用幾句話說你補了哪些重要的東西，請他看右邊的大綱，不喜歡的可以改或刪。`
    : `現在輪到你回覆作者最後一句話。先用 ops 記下他剛剛決定的事，再往下問。`}

只輸出一個 JSON 物件，不要說明文字，不要用 \`\`\` 包起來：
{"title":"故事名稱（沒定就先取一個）","reply":"你要跟作者說的話，不要把問題重複寫在這裡","questions":[{"q":"問題","options":["選項","選項"]}],"ops":[]}
`;
}

const ADDITIONS_MARK = "===AI新增===";

const DRAFT_FORMAT = `【輸出格式】
先輸出故事本身（Markdown），從「# 故事名稱」開始，前面不要有任何話。照這七段寫：
## 背景 ／ ## 真相 ／ ## 地點 ／ ## 人物 ／ ## 事件與時鐘 ／ ## 目標 ／ ## 結局
故事寫完後，單獨一行寫 ${ADDITIONS_MARK}，再用「- 」一行一條，列出大綱沒有、你自己加進去的重要內容（人名、地點、物品、轉折、條件）。沒有就寫「- 無」。`;

export function draftPrompt(repo: string, c: Chat): string {
  return `你是一位克蘇魯風跑團劇本作家。作者跟編輯聊完了，下面是定案的大綱。請寫成一篇完整的故事，之後會由另一個程式轉成遊戲。

【規則】
- 「作者決定」的每一條都要出現，意思不能變。「AI 建議」的作者看過也留下了，一樣要寫進去。
- 大綱沒交代、但故事需要的細節，你可以補，補的要貼合整篇的味道，並在最後列出來。不要改動大綱的真相、人物動機或結局。
- 用大綱的語言寫（預設繁體中文，台灣用語）。文字要有畫面，但這是給主持人用的底稿，寫清楚比寫華麗重要。
- 篇幅 4,000 到 8,000 字。
- 名字從頭到尾一字不差。只能寫原創內容，不要搬任何現成模組的劇情或句子。
- 寫完後照下面的引擎限制最後一節的檢查表自己過一遍，不過的先改好再輸出。不要輸出檢查過程。

${DRAFT_FORMAT}

────────────────────────
【引擎限制】
${skillDoc(repo, "engine-constraints.md")}

────────────────────────
【好故事怎麼寫】
${skillDoc(repo, "story-craft.md")}

────────────────────────
【作者最初的點子】
${c.seed}

【故事名稱】
${c.title}

【定案大綱】
${outlineText(c, false)}

【作者丟掉的東西，不要寫進去】
${c.rejected.map((r) => "- " + r).join("\n") || "（沒有）"}
`;
}

export function revisePrompt(repo: string, c: Chat, ask: string): string {
  return `你是一位克蘇魯風跑團劇本作家。下面是一篇寫好的故事，作者要你改。

【作者要改的】
${ask}

【規則】
- 只改作者要求的地方，以及因此必須跟著改的地方。其他段落原樣保留，一個字都不要動。
- 輸出改完後的**完整**故事，不是片段。
- 改完仍然要符合下面的引擎限制。

${DRAFT_FORMAT}

────────────────────────
【引擎限制】
${skillDoc(repo, "engine-constraints.md")}

────────────────────────
【目前的故事】
${c.draft}
`;
}

// ── reading the model's answers ───────────────────────────────────────────

export function applyReply(c: Chat, raw: string) {
  let j: any;
  try { j = JSON.parse(extractFirstJSON(raw)); }
  catch (e) {
    console.error("[story-machine:chat] 回覆不是合法 JSON：", (e as Error).message, raw.slice(0, 300));
    throw new Error("AI 的回覆格式壞掉了，沒有動到大綱。請按「再試一次」。");
  }
  let reply = str(j?.reply, 4000);
  const questions: Question[] = (Array.isArray(j?.questions) ? j.questions : [])
    .map((q: any) => ({
      q: str(q?.q, 400),
      options: (Array.isArray(q?.options) ? q.options : []).map((o: unknown) => str(o, 300)).filter(Boolean).slice(0, 4),
    }))
    .filter((q: Question) => q.q).slice(0, 2);
  if (!reply && !questions.length) {
    console.error("[story-machine:chat] 回覆是空的：", raw.slice(0, 300));
    throw new Error("AI 沒有說話，沒有動到大綱。請按「再試一次」。");
  }
  const lost: unknown[] = [];
  const changes = applyOps(c, j.ops, c.messages.length, lost);
  if (lost.length) {
    console.error(`[story-machine:chat] 大綱放不下，有 ${lost.length} 項沒記進去：`, JSON.stringify(lost).slice(0, 600));
    reply += `\n\n（系統提醒：大綱放不下，這次有 ${lost.length} 項沒有記進去。請刪掉一些舊的，再叫 AI 補一次。）`;
  }
  c.title = str(j?.title, 60) || c.title;
  c.messages.push({ role: "ai", text: reply, questions, changes });
}

export function applyDraft(c: Chat, raw: string) {
  const text = raw.trim().replace(/^```(?:markdown|md)?\s*\n/, "").replace(/\n```\s*$/, "");
  const at = text.indexOf(ADDITIONS_MARK);
  let story = (at >= 0 ? text.slice(0, at) : text).trim();
  // Models sometimes open with "好的，以下是…"; the story starts at its title.
  const h = story.search(/^# /m);
  if (h > 0 && h < 400) story = story.slice(h);
  if (story.length < 500) {
    console.error("[story-machine:chat] 故事太短：", raw.slice(0, 300));
    throw new Error("AI 寫出來的故事太短或不完整，沒有蓋掉你原本的內容。請再試一次。");
  }
  if (c.draft) c.drafts = [...c.drafts, { text: c.draft, additions: c.additions }].slice(-10);
  c.draft = story;
  c.additions = at < 0 ? [] : text.slice(at + ADDITIONS_MARK.length).split("\n")
    .map((l) => l.replace(/^\s*[-*•]\s*/, "").replace(/^```$/, "").trim())
    .filter((l) => l && l !== "無").slice(0, 60);
}

// ── disk ──────────────────────────────────────────────────────────────────

const dirOf = (repo: string, id: string) => path.join(repo, "stories", `chat-${id}`);
const fileOf = (repo: string, id: string) => path.join(dirOf(repo, id), "chat.json");
export const validId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9]{4,20}$/.test(id);

export function saveChat(repo: string, c: Chat) {
  c.updated = new Date().toISOString();
  fs.mkdirSync(dirOf(repo, c.id), { recursive: true });
  // Write aside then rename, so a crash mid-write cannot eat the conversation.
  const f = fileOf(repo, c.id);
  fs.writeFileSync(f + ".tmp", JSON.stringify(c, null, 2));
  fs.renameSync(f + ".tmp", f);
  if (c.draft) fs.writeFileSync(path.join(dirOf(repo, c.id), "story.md"), c.draft + "\n");
}

export function loadChat(repo: string, id: string): Chat | null {
  if (!validId(id) || !fs.existsSync(fileOf(repo, id))) return null;
  try { return { ...newChat(id, ""), ...JSON.parse(fs.readFileSync(fileOf(repo, id), "utf-8")) }; }
  catch (e) { console.error(`[story-machine:chat] 讀不到 ${fileOf(repo, id)}：`, (e as Error).message); return null; }
}

export function listChats(repo: string) {
  const root = path.join(repo, "stories");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((n) => n.startsWith("chat-"))
    .map((n) => loadChat(repo, n.slice(5))).filter((c): c is Chat => !!c)
    .map((c) => ({ id: c.id, title: c.title, updated: c.updated, messages: c.messages.length, items: c.items.length, hasDraft: !!c.draft, tokens: c.tokens }))
    .sort((a, b) => (a.updated < b.updated ? 1 : -1));
}
