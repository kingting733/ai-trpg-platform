// The rules a player only notices when they are wrong: a thing the story hands
// over is really in the bag, a failed storyteller costs nothing, a safe needs
// dice, and everybody gets the last round. Played through the site's own turn
// address with both players signed in; no pictures, so it takes seconds.
export const RULES_STORY = {
  opening: "超級市場只剩一盞燈。陳家瑜站在收銀台後面。",
  npcs: [{ id: "npc_yu", name: "陳家瑜", hp: 40, mp: 10, str: 50, con: 50, siz: 50, dex: 20, disposition: "neutral", personality: "累", goal: "下班" }],
  objectives: [{ id: "obj_never", text: "全隊抵達屋頂", required: true, judge: "auto", when: [["visit:roof"]] }],
  endings: [{ id: "end_late", name: "天亮上架", type: "failure", condition: [["round:9"]], description: "鐵門沒有再打開。", priority: 1 }],
  location_graph: {
    version: 2, travel_mode: "edges", containers: [], npc_encounters: [], edges: [],
    nodes: [
      { id: "shop", name: "超級市場", desc: "收銀台、牆角的保險箱。", initial: "unlocked", unlock: [], discovers: [], on_enter: "", locked_narration: "", stuck_hint: "", evidence: [
        { id: "ev_slip", name: "宵夜收據", how: "查看結帳機吐出來的收據", when: [], tags: [] },
        { id: "ev_card", name: "員工門卡", how: "把宵夜收據拿給陳家瑜看，向她拿員工門卡", when: [["item:ev_slip"]], tags: [] },
        { id: "ev_deed", name: "契約原本", how: "撬開牆角的保險箱，或用陳家瑜說出的密碼打開保險箱", when: [], tags: [] },
      ] },
      { id: "roof", name: "屋頂", desc: "風很大。", initial: "hidden", unlock: [["item:ev_none"]], discovers: [], on_enter: "", locked_narration: "", stuck_hint: "", evidence: [] },
    ],
    npc_placements: [{ npc: "npc_yu", at: "shop", when: [] }],
  },
};

export async function rules({ browser, url, db, ai, accounts, storyId, note }) {
  const results = [];
  const check = (name, ok, detail = "") => { results.push({ name: `規則：${name}`, ok: !!ok, detail: ok ? "" : String(detail) }); note(`${ok ? "✓" : "✗"} 規則：${name}${ok || !detail ? "" : `：${detail}`}`); return ok; };
  const contexts = [];
  try {
    const pages = {};
    for (const a of accounts) {
      const context = await browser.newContext({ locale: "zh-TW" }); contexts.push(context);
      const page = pages[a.id] = await context.newPage();
      await page.goto(`${url}/login?next=${encodeURIComponent("/play/hub")}`);
      await page.fill('input[type="email"]', a.email); await page.fill('input[type="password"]', a.password);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL((u) => u.pathname === "/play/hub", { timeout: 15000 });
    }
    // The room the two just finished, set back to the first turn of another story.
    const cols = ["npcs", "objectives", "endings", "location_graph"];
    await db.query("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false)");
    await db.query(`update scenarios set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`, [storyId, ...cols.map((c) => JSON.stringify(RULES_STORY[c]))]);
    await db.query("delete from story_logs");
    // Far more life than normal: 陳家瑜 hits back at random, and with one player
    // down a round is rightly over after the other one, which is not what we test.
    await db.query("update characters set hp = 99, san = 60, str = 95, dex = case when user_id = $1 then 80 else 40 end", [accounts[0].id]);
    await db.query(`update rooms set status = 'in_progress', current_round = 1, current_turn_player_id = $1, location_state = null, inventory = '[]', npc_states = '{}',
      story_ledger = '[]', story_summary = null, objectives = '[]', objective_progress = '{}', pending_objective_turns = '[]', first_aid_log = null, ending_type = null, ending_title = null, ending_summary = null, turn_lock_until = null`, [accounts[0].id]);
    await db.query("select set_config('request.jwt.claims', '', false)");
    const [{ id: roomId }] = await db.query("select id from rooms");
    await db.query("insert into story_logs (room_id, round_number, entry_type, content) values ($1, 1, 'gm_response', $2)", [roomId, RULES_STORY.opening]);

    const room = async () => (await db.query("select * from rooms"))[0];
    const bag = async () => ((await room()).inventory ?? []).map((i) => i.name + (i.evidence_id ? "*" : ""));
    const rows = async () => db.query("select entry_type, content, roll_result r from story_logs order by created_at, id");
    const lastRoll = async () => (await db.query("select roll_result r from story_logs where entry_type = 'action' order by created_at desc limit 1"))[0]?.r;
    /** Whoever's turn it is acts. `script` = what the storyteller answers. */
    async function act(text, script = {}, skill = null) {
      const r = await room(); ai.script.push(...(Array.isArray(script) ? script : [script]));
      const out = await pages[r.current_turn_player_id].evaluate(async (body) => {
        const res = await fetch("/api/gm/respond", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, text: await res.text() };
      }, { roomId, actionText: text, forcedSkill: skill, expectedRound: r.current_round });
      const left = ai.script.splice(0);
      if (left.length) check(`「${text}」有問到說故事的 AI`, false, `${out.status} ${out.text.slice(0, 200)}`);
      return out.text.trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return {}; } }).pop();
    }

    await act("跟陳家瑜聊今天的班表", { scene: "陳家瑜把一張門卡推過來。", data: { obtained: ["ev_card"], items: { acquired: [{ name: "員工門卡" }], consumed: [] }, choices: ["[說服] 拿出東西換契約原本", "[偵查] 查看收銀台底下"] } });
    check("選項不會先說出還沒看過的東西", !(await room()).current_choices.some((c) => /契約/.test(c)), (await room()).current_choices.join("／"));
    check("條件還沒到，AI 說給了也不算", (await bag()).length === 0, await bag());
    await act("我拿起結帳機吐出來的收據，特別看一下時間", { scene: "收據還是溫的。" });
    check("說出「特別」也拿得到東西，而且不用擲骰", (await bag()).join() === "宵夜收據*" && (await lastRoll())?.d100_roll == null, `${await bag()}／${(await lastRoll())?.d100_roll}`);
    await act("我站在原地發呆", { scene: "什麼都沒有發生。", data: { obtained: ["ev_deed"] } });
    check("沒有撬保險箱，AI 說拿到契約也不算", (await bag()).join() === "宵夜收據*", await bag());
    const step = await act("把那張小紙條遞過去，看她怎麼說", { scene: "陳家瑜看了很久，把門卡放進你手裡。", data: { obtained: ["ev_card"], items: { acquired: [{ name: "舊門卡" }], consumed: [] } } });
    check("系統看不懂的說法，AI 回報後東西真的進包包，而且只有一份", (await bag()).join() === "宵夜收據*,員工門卡*", `${await bag()} ${JSON.stringify(step).slice(0, 200)}`);
    check("拿到東西的那一行有寫在故事裡", (await rows()).some((r) => r.content === "📦 取得物品：員工門卡"));
    check("伺服器的地圖紀錄也有這件東西", (await room()).location_state.evidence_found.includes("ev_card"));

    // The storyteller breaks in the middle of a fight: nothing may be left over.
    const snap = async () => JSON.stringify([(await room()), await db.query("select id, hp, san, mp from characters order by id"), await rows()].map((x) => ({ ...x, updated_at: 0, turn_lock_until: 0 })));
    const before = await snap();
    const failed = await act("用拳頭攻擊陳家瑜", ["fail", "fail"]);
    check("AI 壞掉時，告訴玩家沒有扣回合", failed?.retry === true && /沒有扣回合/.test(failed?.error ?? ""), JSON.stringify(failed));
    const after = await snap();
    check("AI 壞掉時，生命、地圖、包包、故事、輪到誰，全部回到行動之前", before === after, `${before.slice(0, 1500)}\n${after.slice(0, 1500)}`);
    check("AI 壞掉後沒有鎖住房間", !(await room()).turn_lock_until);
    await act("用拳頭攻擊陳家瑜", { scene: "拳頭落下。" });
    const hit = await lastRoll();
    check("再送一次就能繼續，也有擲骰", hit?.d100_roll != null, JSON.stringify(hit));
    // Same turn, same dice: fail once more, look at the throw the player saw, retry.
    const watch = async (text, script) => { const r = await room(); ai.script.push(...script);
      const raw = await pages[r.current_turn_player_id].evaluate(async (body) => (await fetch("/api/gm/respond", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).text(), { roomId, actionText: text, forcedSkill: null, expectedRound: r.current_round });
      ai.script.splice(0);
      return raw.trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "prelude")?.rows.find((x) => x.entry_type === "action")?.roll_result; };
    const roll1 = await watch("我用扳手撬開保險箱", ["fail", "fail"]), roll2 = await watch("我用扳手撬開保險箱", [{ scene: "金屬發出很長的聲音。" }]);
    check("撬保險箱要擲骰", roll1?.d100_roll != null && roll1.stat_used === "STR", JSON.stringify(roll1));
    check("重送不能重擲：骰子一模一樣", JSON.stringify(roll1) === JSON.stringify(roll2), `${JSON.stringify(roll1)}\n${JSON.stringify(roll2)}`);
    const won = (r) => r?.outcome === "success" || r?.outcome === "critical_success";
    check("撬開成功才拿得到，失敗就拿不到", won(roll2) === (await bag()).includes("契約原本*"), `${roll2?.outcome} ${await bag()}`);

    // The last round belongs to everybody.
    for (let i = 0; i < 20 && (await room()).current_round < 9; i++) await act("我等著看會發生什麼事", {});
    const r9 = await room();
    check("走到第 9 回合時還沒結束", r9.status === "in_progress" && r9.current_round === 9, `${r9.status} ${r9.current_round}`);
    await act("我看著時鐘", {});
    check("最後一回合，第一位行動後遊戲還在，輪到第二位", (await room()).status === "in_progress" && (await room()).current_turn_player_id !== r9.current_turn_player_id, (await room()).status);
    await act("我也看著時鐘", {});
    check("第二位也行動完，才結束", (await room()).status === "completed" && (await room()).ending_type === "failure", (await room()).status);
  } catch (e) { check("規則測試可以跑完", false, e.stack?.slice(0, 600)); }
  for (const c of contexts) await c.close();
  return results;
}
