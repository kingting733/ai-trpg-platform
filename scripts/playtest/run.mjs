// 自動試玩檢查。用法看 README.md。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ANON_KEY, SERVICE_KEY, startDatabase } from "./db.mjs";
import { startAi } from "./ai.mjs";
import { startSite } from "./site.mjs";
import { BREAKS } from "./breaks.mjs";
import { play } from "./play.mjs";
import { rules } from "./rules.mjs";
import { STORY } from "./story.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const option = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const repo = resolve(option("app") ?? join(here, "../..")), broken = option("break"), port = Number(option("port") ?? 4390);
if (broken && !BREAKS[broken]) { console.error(`沒有「${broken}」這種壞法。可以用：${Object.keys(BREAKS).join("、")}`); process.exit(2); }
const work = resolve(option("work") ?? join(here, "../../..", "trpg-scratch/playtest"), broken ? `broken-${port}` : "site");
const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, "-");
const out = join(here, "results", stamp + (port === 4390 ? "" : `-${port}`) + (broken ? `-${broken}` : ""));
mkdirSync(out, { recursive: true });

// What the site rightly logs when this check makes the storyteller fail.
const ON_PURPOSE = /streaming attempt \d\/2 parse failed: AI API error: \{\}|turn stream failed for room=\S+ Error: the GM gave no narration|narration failed, turn undone/;
const started = [], t0 = Date.now(), html = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
let report = { results: [], shots: [] };
try {
  const db = await startDatabase({ port: port + 1, repo }); started.push(db);
  const ai = await startAi({ port: port + 2 }); started.push(ai);
  const accounts = [1, 2].map((n) => ({ email: `player${n}@playtest.test`, password: `playtest-${n}`, name: ["周子安", "何曉晴"][n - 1] }));
  for (const a of accounts) a.id = await db.addAccount(a.email, a.password, a.name);
  const keys = Object.keys(STORY), json = (v) => v && typeof v === "object" ? JSON.stringify(v) : v;
  // Published the way an approved story is: by the site's own service account.
  await db.query("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false)");
  const [{ id: storyId }] = await db.query(`insert into scenarios (creator_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`, [accounts[0].id, ...keys.map((k) => json(STORY[k]))]);
  await db.query("select set_config('request.jwt.claims', '', false)");
  const site = await startSite({ repo, dir: work, port, dbPort: port + 1, aiPort: port + 2, anonKey: ANON_KEY, serviceKey: SERVICE_KEY, breakWith: BREAKS[broken]?.apply, breakName: broken, onStep: console.log }); started.push(site);
  const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  const browser = await chromium.launch(chrome ? { executablePath: chrome } : { channel: "chrome" }); started.push({ stop: () => browser.close() });
  report = await play({ browser, url: site.url, db, ai, storyId, accounts, out, note: console.log });
  report.results.push(...await rules({ browser, url: site.url, db, ai, accounts, storyId, note: console.log }));
  const add = (name, list) => report.results.push({ name, ok: !list.length, detail: [...new Set(list)].slice(0, 6).join("\n") });
  add("資料庫沒有拒絕任何要求", db.problems);
  add("伺服器沒有記錄錯誤", site.logs.filter((l) => /⨯|error|failed|exception|fallback/i.test(l) && !ON_PURPOSE.test(l)));
  add("每一種 AI 問題都有準備好的回答", ai.problems);
  if (db.fresh.length) report.results.push({ name: "這次有新的資料庫檔案，上線前要先在 Supabase 執行", ok: true, warn: true, detail: db.fresh.join("\n") });
  writeFileSync(join(out, "server.log"), site.logs.join("\n"));
} catch (e) {
  report.results.push({ name: e.log ? e.message : "檢查程式可以跑完", ok: false, detail: e.log ? e.log.slice(-1500) : e.stack });
} finally { for (const s of started.reverse()) await s.stop(); }

const bad = report.results.filter((r) => !r.ok), warned = report.results.filter((r) => r.warn), secs = Math.round((Date.now() - t0) / 1000);
const verdict = bad.length ? `沒通過：${bad.length} 項有問題` : "通過";
const row = (r) => `<li class="${r.warn ? "warn" : r.ok ? "ok" : "bad"}">${html(r.name)}${r.detail ? `<pre>${html(r.detail)}</pre>` : ""}</li>`;
writeFileSync(join(out, "report.html"), `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>自動試玩檢查：${verdict}</title>
<style>body{font:16px/1.6 "Microsoft JhengHei",sans-serif;background:#0c0a07;color:#e4d8be;max-width:1100px;margin:auto;padding:32px 20px}h1{color:${bad.length ? "#f08a7f" : "#c9a96e"}}ul{padding:0;list-style:none}li{padding:3px 0}li:before{content:"✓ ";color:#6ee7b7}.bad:before{content:"✗ ";color:#f08a7f}.warn:before{content:"！ ";color:#fdba74}pre{white-space:pre-wrap;margin:4px 0 8px 20px;color:#fdba74;font-size:13px}.shots{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start}figure{margin:0}img{height:520px;max-width:100%;object-fit:contain;border:1px solid #2e2416}figcaption{font-size:14px;color:#a1a1aa}</style>
<h1>自動試玩檢查：${verdict}</h1><p>${stamp}，花了 ${secs} 秒，共 ${report.results.length} 項。${broken ? `這次故意弄壞：${html(BREAKS[broken].what)}` : ""}</p>
${bad.length ? `<h2>有問題</h2><ul>${bad.map(row).join("")}</ul>` : ""}${warned.length ? `<h2>提醒（不算沒通過）</h2><ul>${warned.map(row).join("")}</ul>` : ""}
<h2>畫面</h2><div class="shots">${report.shots.map((s) => `<figure><img src="data:image/png;base64,${readFileSync(join(out, s.file)).toString("base64")}" alt=""><figcaption>${html(s.caption)}（${s.who}）</figcaption></figure>`).join("")}</div>
<h2>全部項目</h2><ul>${report.results.map(row).join("")}</ul></html>`);
// Keep the newest ten reports; older ones are only pictures of old runs.
const runs = readdirSync(join(here, "results")).sort(); for (const old of runs.slice(0, -10)) rmSync(join(here, "results", old), { recursive: true, force: true });
for (const r of warned) console.log(`！ ${r.name}：${r.detail}`);
console.log(`\n${verdict}（${secs} 秒）${bad.map((r) => `\n  ✗ ${r.name}${r.detail ? `：${r.detail}` : ""}`).join("")}\n報告：${join(out, "report.html")}`);
process.exit(bad.length ? 1 : 0);
