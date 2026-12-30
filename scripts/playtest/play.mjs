// Two players in two real browser windows, one phone and one desktop, playing
// one short game from sign-in to the ending through the page itself.
import { join } from "node:path";
import { OPENING, SCENES, EPILOGUE, STORY } from "./story.mjs";

const plain = (s) => s.replace(/\[\[\/?\w+\]\]|\*\*/g, "");
const squash = (s) => s.replace(/\s+/g, "");
/** Things a player must never read: raw markers, AI data, code words. */
const LEAK = /\[\[|\]\]|\*\*|<<<|>>>|"(?:choices|memory|npc_exits)"|undefined|NaN|\[object|null/;
const pieces = (s) => plain(s).split(/\n\n/).map(squash);

export async function play({ browser, url, db, ai, storyId, accounts, out, note }) {
  const results = [], shots = [];
  const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail: ok ? "" : String(detail) }); note(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : `：${detail}`}`); return ok; };
  const warn = (name, detail) => results.push({ name, ok: true, warn: true, detail });
  const shot = async (p, caption) => { const file = `${String(shots.length + 1).padStart(2, "0")}.png`; await p.page.screenshot({ path: join(out, file) }); shots.push({ file, caption, who: p.label }); };
  /** Wait for something on screen; if it never comes, that is the finding. */
  const until = async (p, name, fn, arg, ms = 15000) => {
    try { await p.page.waitForFunction(fn, arg, { timeout: ms, polling: 100 }); check(name, true); }
    catch { check(name, false, `等了 ${ms / 1000} 秒都沒有出現（${p.label}）`); throw new Stop(name); }
  };
  const press = async (p, name, locator) => {
    try { await locator.click({ timeout: 10000 }); }
    catch (e) { check(name, false, /intercepts pointer/.test(e.message) ? "按鈕被別的東西蓋住，按不到" : "找不到按鈕，或按鈕不能按"); throw new Stop(name); }
  };

  const join_ = async (account, label, options) => {
    const context = await browser.newContext({ locale: "zh-TW", ...options });
    // Watch the story while it is still being typed out.
    await context.addInitScript(() => {
      window.__seen = [];
      new MutationObserver(() => document.querySelectorAll(".rm-prose").forEach((e) => { const m = e.textContent.match(/\[\[\S{0,8}|\*\*|<<<|"choices"/); if (m && window.__seen.length < 20 && !window.__seen.includes(m[0])) window.__seen.push(m[0]); }))
        .observe(document, { subtree: true, childList: true, characterData: true });
    });
    const page = await context.newPage(), p = { page, context, label, account, errors: [] };
    page.on("pageerror", (e) => p.errors.push(`網頁程式出錯：${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && p.errors.push(`網頁記錄了錯誤：${m.text().slice(0, 200)}`));
    // 406 = "asked for one row, there is none yet", which the pages use on purpose.
    page.on("response", (r) => r.status() >= 400 && r.status() !== 406 && p.errors.push(`${r.status()} ${r.request().method()} ${r.url().replace(url, "").replace(/^http:\/\/127\.0\.0\.1:\d+/, "資料庫 ")}`.slice(0, 220)));
    return p;
  };
  const phone = await join_(accounts[0], "手機玩家", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const desk = await join_(accounts[1], "電腦玩家", { viewport: { width: 1280, height: 800 } });
  const both = [phone, desk];
  const storyOf = (p) => p.page.evaluate(() => [...document.querySelectorAll(".rm-prose")].map((e) => e.textContent).join("\n"));
  const shows = ([want, sel]) => { const t = [...document.querySelectorAll(sel)].map((e) => e.textContent).join("").replace(/\[\[\/?\w+\]\]|\*\*|\s+/g, ""); return want.every((w) => t.includes(w)); };

  async function signIn(p, next) {
    await p.page.goto(`${url}/login?next=${encodeURIComponent(next)}`);
    await p.page.fill('input[type="email"]', p.account.email); await p.page.fill('input[type="password"]', p.account.password);
    await press(p, `${p.label}登入`, p.page.locator('button[type="submit"]'));
    try { await p.page.waitForURL((u) => u.pathname === next, { timeout: 15000 }); check(`${p.label}可以登入`, true); }
    catch { check(`${p.label}可以登入`, false, await p.page.locator("form").innerText().catch(() => "")); throw new Stop("登入"); }
  }
  const go = async (p, name, pattern) => {
    try { await p.page.waitForURL(pattern, { timeout: 20000 }); check(name, true); }
    catch { check(name, false, `停在 ${new URL(p.page.url()).pathname}。${(await p.page.locator('[role="alert"], .text-red-400').allInnerTexts()).join(" ")}`); throw new Stop(name); }
  };

  const count = async () => (await db.query("select count(*)::int n from story_logs where entry_type = 'action'"))[0].n;
  /** The checks every turn has in common, after `act` has sent the action. */
  async function turn(n, title, act, { dice, last }) {
    let me = null;
    for (let i = 0; i < 150 && !me; i++) {
      for (const p of both) if (await p.page.locator(".rm-say input:enabled").count()) me = p;
      if (!me) await phone.page.waitForTimeout(100);
    }
    if (!check(`第 ${n} 次行動：輪得到人`, me, "兩位玩家都不能行動，遊戲卡住了")) throw new Stop("卡住");
    const other = both.find((p) => p !== me), t0 = Date.now(), before = await count();
    const text = await act(me);
    await until(me, `第 ${n} 次行動：${title}，畫面有出現`, ([want, old]) => { const d = [...document.querySelectorAll(".rm-deed")]; return d.length > old && d.at(-1).textContent.replace(/\s+/g, "").includes(want); }, [squash(text), before], 12000);
    // The page draws the action at once; the server saves it a moment later.
    for (let i = 0; i < 80 && (await count()) === before; i++) await me.page.waitForTimeout(50);
    const [saved] = await db.query("select roll_result r, content from story_logs where entry_type = 'action' order by created_at desc limit 1");
    if (dice) {
      const roll = saved?.r?.d100_roll;
      check(`第 ${n} 次行動：伺服器有擲骰`, roll != null, "這個行動應該要檢定");
      await until(me, `第 ${n} 次行動：骰子動畫有播，也有停下來`, () => /擲出 \d+/.test(document.querySelector(".dc")?.getAttribute("aria-label") ?? ""), null, 12000);
      const label = await me.page.locator(".dc").getAttribute("aria-label").catch(() => "");
      check(`第 ${n} 次行動：骰子的數字和伺服器一樣`, label?.includes(`擲出 ${roll}，`), `畫面「${label}」，伺服器 ${roll}`);
      if (n === 1) { await me.page.waitForTimeout(500); await shot(me, `骰子停在 ${roll}`); }
    }
    const want = pieces(SCENES[n - 1]);
    if (!last) {
      await until(me, `第 ${n} 次行動：故事有寫出來`, shows, [want, ".rm-prose"], 30000);
      await until(other, `第 ${n} 次行動：${other.label}也看得到同一段故事`, shows, [want, ".rm-prose"], 15000);
      await until(other, `第 ${n} 次行動：換${other.label}行動`, () => !!document.querySelector(".rm-say input:enabled"), null, 15000);
      if (dice) check(`第 ${n} 次行動：故事裡留下擲骰結果`, (await me.page.locator(".rm-d100").allInnerTexts()).includes(String(saved.r.d100_roll)));
    }
    const now = await count();
    check(`第 ${n} 次行動：只算一次，沒有重複`, now === before + 1, `多了 ${now - before} 筆`);
    const [room] = await db.query("select turn_lock_until > now() locked from rooms");
    if (!last) check(`第 ${n} 次行動：回合有解鎖`, !room.locked, "還鎖著，下一位要等");
    note(`   （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
    return { me, other };
  }

  /** Choices are there, complete, and a thumb can reach them. */
  async function choices(p, when) {
    await until(p, `${when}：選項有出現`, () => document.querySelectorAll(".rm-choice").length >= 2, null, 15000);
    const list = await p.page.locator(".rm-choice").allInnerTexts();
    check(`${when}：有兩個建議，加上「去別的地方」`, list.length === 3 && list[2].includes("去別的地方"), list.join("／"));
    check(`${when}：選項沒有露出記號`, !list.some((t) => LEAK.test(t)), list.join("／"));
    const hidden = await p.page.evaluate(async () => {
      const el = document.querySelector(".rm-choice:last-of-type"); el.scrollIntoView({ block: "end" });
      await new Promise((r) => setTimeout(r, 400));
      const b = el.getBoundingClientRect(), hit = document.elementFromPoint(b.x + b.width / 2, b.bottom - 6);
      return !el.contains(hit);
    });
    check(`${when}：最後一個選項沒有被擋住`, !hidden, "下面的輸入列蓋住了選項");
    const wide = await p.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(`${when}：畫面沒有超出螢幕寬度`, wide <= 1, `多出 ${wide} 點`);
    return list;
  }

  try {
    await signIn(phone, `/scenarios/${storyId}`); await signIn(desk, "/play/hub");
    await press(phone, "建立房間", phone.page.getByRole("button", { name: "建立房間" }));
    await go(phone, "手機玩家開了房間", /\/lobby$/);
    const [{ room_code }] = await db.query("select room_code from rooms");
    await press(desk, "用代碼加入", desk.page.getByRole("button", { name: "用代碼加入房間" }));
    await desk.page.getByPlaceholder("XXXXX").fill(room_code);
    await press(desk, "加入", desk.page.getByRole("dialog").getByRole("button", { name: "加入", exact: true }));
    await go(desk, "電腦玩家用代碼加入", /\/lobby$/);
    await until(phone, "等候室看得到兩位玩家", () => document.body.innerText.includes("玩家（2/"));
    await shot(phone, "等候室");
    await press(phone, "開始遊戲", phone.page.getByRole("button", { name: /^開始遊戲/ }));
    // Every new account's free card has the same name; tell the two apart.
    for (const a of accounts) await db.query("update character_cards set name = $1 where user_id = $2", [a.name, a.id]);
    for (const p of both) {
      await go(p, `${p.label}來到選調查員`, /\/select-card$/);
      await press(p, `${p.label}選卡`, p.page.locator("button.gtap").first());
      await press(p, `${p.label}帶卡出戰`, p.page.getByRole("button", { name: /帶這位出戰/ }));
      await go(p, `${p.label}進入遊戲`, /\/rooms\/[\w-]+$/);
    }
    await press(phone, "開始冒險", phone.page.getByRole("button", { name: "開始冒險" }));
    for (const p of both) await until(p, `${p.label}看得到開場故事`, shows, [pieces(OPENING), ".rm-prose"], 25000);

    // The storyteller is out of order: nothing is spent, and the words come back.
    {
      const p = await phone.page.locator(".rm-say input:enabled").count() ? phone : desk, text = "仔細檢查書桌的抽屜";
      const said = p.page.waitForEvent("dialog", { timeout: 20000 }).then(async (d) => { const m = d.message(); await d.accept(); return m; }).catch(() => "");
      const vitals = () => db.query("select id, hp, san, mp from characters order by id"), before = JSON.stringify(await vitals());
      ai.script.push("fail", "fail");
      await p.page.fill(".rm-say input", text); await press(p, "AI 壞掉時送出行動", p.page.getByRole("button", { name: "送出行動" }));
      check("AI 壞掉：玩家看到「沒有扣回合」", /沒有扣回合/.test(await said), "沒有跳出說明");
      await until(p, "AI 壞掉：打的字還在輸入框裡，可以直接重送", (t) => document.querySelector(".rm-say input:enabled")?.value === t, text, 10000);
      check("AI 壞掉：沒有留下行動，回合和生命也沒變", (await count()) === 0 && JSON.stringify(await vitals()) === before && (await db.query("select current_round r from rooms"))[0].r === 1);
      check("AI 壞掉：畫面上也沒有留下那次行動", await p.page.locator(".rm-deed").count() === 0);
      await p.page.fill(".rm-say input", "");
    }
    const first = await turn(1, "自己打字", async (p) => {
      await choices(p, "開場後"); await shot(p, "開場故事和選項");
      const text = "仔細檢查書桌的抽屜";
      await p.page.fill(".rm-say input", text); await press(p, "送出行動", p.page.getByRole("button", { name: "送出行動" }));
      return text;
    }, { dice: true });
    await shot(first.me, "擲骰之後的故事");
    await turn(2, "點選項", async (p) => {
      const list = await choices(p, "第 1 段故事後"); await shot(p, "換下一位，選項換新");
      const old = (await db.query("select content from story_logs where entry_type = 'action'")).map((r) => r.content);
      check("選項有跟著故事更新", !old.includes(list[0]) && !list[0].includes("第一層"), list[0]);
      const body = await p.page.locator(".rm-choice > span:first-child").first().innerText();
      await press(p, "點第一個選項", p.page.locator(".rm-choice").first());
      return body;
    }, { dice: true });
    const walk = async (p) => {
      await press(p, "去別的地方", p.page.getByRole("button", { name: /去別的地方/ }));
      const place = p.page.locator("dialog[open]").getByRole("button", { name: /碼頭/ });
      await place.waitFor({ timeout: 5000 }).catch(() => {}); await p.page.waitForTimeout(500); await shot(p, "選擇要去的地方");
      await press(p, "選碼頭", place);
      return "碼頭";
    };
    await turn(3, "換地方", walk, {});
    check("伺服器記下新的位置", Object.values((await db.query("select location_state s from rooms"))[0].s.positions ?? {}).includes("dock"));
    // Compare what the screen says about a character with what the server holds.
    for (const c of await db.query("select name, hp, san from characters")) {
      const labels = await desk.page.locator(".rm-mate").evaluateAll((e) => e.map((x) => x.getAttribute("aria-label")));
      check(`${c.name}的生命和理智，畫面和伺服器一樣`, labels.some((l) => l.includes(`${c.name}，生命 ${c.hp}，理智 ${c.san}`)), labels.join("／"));
    }
    for (const p of both) {
      const text = await storyOf(p), hit = text.match(LEAK);
      check(`${p.label}的故事沒有露出記號或程式碼`, !hit, hit && `「${text.slice(Math.max(0, hit.index - 12), hit.index + 18)}」`);
    }
    const end = await turn(4, "換地方", walk, { last: true });
    for (const p of both) await until(p, `${p.label}看得到結局`, shows, [[squash("天亮之前"), squash(EPILOGUE)], "main, body"], 30000);
    check("遊戲在伺服器上也結束了", (await db.query("select status from rooms"))[0].status === "completed");
    await shot(end.me, "結局");
  } catch (e) {
    if (!(e instanceof Stop)) check("自動玩家沒有出錯", false, e.message.split("\n")[0]);
    for (const p of both) await shot(p, "停在這裡").catch(() => {});
  }
  for (const p of both) {
    const seen = await p.page.evaluate(() => window.__seen).catch(() => []);
    if (seen?.length) warn(`${p.label}：故事還在寫的時候，閃過半截記號`, seen.join(" "));
    check(`${p.label}的網頁沒有錯誤`, !p.errors.length, [...new Set(p.errors)].slice(0, 5).join("；"));
    await p.context.close();
  }
  return { results, shots, title: STORY.title };
}
class Stop extends Error {}
