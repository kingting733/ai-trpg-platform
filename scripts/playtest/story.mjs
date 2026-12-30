// The test story and everything the stand-in AI says. Written for this check,
// never shown to real players.
export const STORY = {
  title: "自動試玩：雨夜燈塔",
  description: "一座停電的燈塔，和一本少了最後一頁的日誌。",
  genre: "懸疑", language: "zh-TW", difficulty: "Normal", max_players: 4, estimated_play_time: 30,
  background: "暴雨夜，燈塔停電，看守人失蹤。", opening_scene: "調查員們在雨中推開燈塔的門。",
  status: "published",
  tags: [], locations: [], threats: [], traps: [], key_items: [], clues: [],
  npcs: [{ id: "npc_lin", name: "林伯", hp: 11, mp: 10, str: 50, con: 50, siz: 60, dex: 45, app: 50, int: 60, pow: 55, edu: 50, luck: 50, personality: "話少，怕打雷", goal: "找回日誌的最後一頁" }],
  objectives: [{ id: "obj_leave", text: "全隊抵達碼頭", required: true, judge: "auto", when: [["visit:dock"]] }],
  endings: [{ id: "end_dock", name: "天亮之前", type: "victory", condition: [["visit:dock"]], description: "船來了，燈塔重新亮起。", priority: 1 }],
  location_graph: {
    version: 2, travel_mode: "edges", containers: [], npc_encounters: [],
    nodes: [
      { id: "hall", name: "燈塔大廳", desc: "一張舊書桌，一道往外的門。", initial: "unlocked", unlock: [], discovers: ["dock"], on_enter: "", locked_narration: "", stuck_hint: "", evidence: [] },
      { id: "dock", name: "碼頭", desc: "木棧道，浪很大。", initial: "unlocked", unlock: [], discovers: [], on_enter: "", locked_narration: "", stuck_hint: "", evidence: [] },
    ],
    edges: [{ from: "hall", to: "dock", two_way: true }],
    npc_placements: [{ npc: "npc_lin", at: "hall", when: [] }],
  },
};

export const OPENING = "雨水順著門縫流進燈塔大廳。\n\n林伯提著燈站在書桌旁邊，燈光照不到樓梯上面。";
/** One scene per turn, in order. The game must show each of them once. */
export const SCENES = [
  "抽屜卡了一下才打開，裡面有一本**[[key]]看守日誌[[/key]]**。\n\n[[dread]]最後一頁被人撕掉了。[[/dread]]林伯別開了臉。",
  "林伯把燈放在桌上。\n\n[[whisper]]「我聽見樓上有人走路。」[[/whisper]]他的手在發抖。",
  "木棧道在腳下搖晃，浪打上來，又退回去。\n\n遠處有一盞船燈。",
  "船靠岸的時候，燈塔頂上的燈亮了。\n\n沒有人回頭看是誰點的。",
];
/** Suggestions change every turn, so a stale list can be told from a new one. */
export const choicesFor = (n) => [`[偵查] 查看第${["一", "二", "三", "四", "五", "六"][n] ?? "多"}層的窗戶`, "向林伯打聽昨晚的事"];
export const EPILOGUE = "天亮以後，雨停了。看守日誌留在船艙的桌上，最後一頁一直沒有找到。";
