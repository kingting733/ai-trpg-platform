// Rule-based action resolution — CoC d100 roll-under system.
// Skill-first: match action to a named skill and roll against its full stored
// value. Raw stats are fallbacks only when no skill applies.

import type { SkillPoints } from "@/lib/cards/dice";
import { isPlainQuestion } from "@/lib/game/talk";

export type StatKey = "str" | "con" | "dex" | "app" | "int" | "pow" | "edu" | "luck";
export type Category = "physical" | "mental" | "social" | "luck" | "sanity";
export type Outcome = "critical_success" | "success" | "failure" | "critical_failure";

export interface RollResult {
  requires_check:      boolean;
  stat_used:           string | null;   // skill name or stat key, for display
  target:              number | null;   // roll-under value
  d100_roll:           number | null;
  outcome:             Outcome | null;
  hp_change:           number;
  san_change:          number;
  consequence_summary: string;
  san_check?:          SanCheckResult | null;  // horror-triggered SAN check
  attack?:             AttackResult | null;    // contested-attack detail (dodge + damage)
}

export type SanSeverity = "obvious" | "strong" | "core" | "final";

export interface SanCheckResult {
  severity:       SanSeverity;
  severity_label: string;   // Chinese label for UI/GM
  trigger_text:   string;   // the horror keyword that fired this check (what they saw)
  pow:            number;    // roll-under target
  roll:           number;    // d100
  success:        boolean;   // roll <= pow
  san_loss:       number;    // points lost this check
}

export interface CheckCharacter {
  hp: number; san: number; mp: number;
  str: number; con: number; siz: number; dex: number; app: number;
  int: number; pow: number; edu: number; luck: number;
  skills?: SkillPoints | null;
}

// ─── Skill rules (checked first, in priority order) ──────────────────────────

interface SkillRule {
  skillKey:     string;           // key in char.skills
  displayName:  string;           // shown in dice result UI & GM prompt
  category:     Category;
  baseValue:    (c: CheckCharacter) => number;  // fallback when skill not allocated
  keywords:     string[];
}

/** Skills the server rolls BY ITSELF and a player can never spend a turn on.
 *  閃避 is a reaction: resolveAttack rolls it after an attack connects. A turn
 *  spent on 「閃避」 used to roll its own d100 that nothing read — a player saw
 *  「成功 — 及時避開了危險」 and was killed by the same enemy a line later. */
export const PASSIVE_SKILLS: ReadonlySet<string> = new Set(["dodge"]);

const SKILL_RULES: SkillRule[] = [
  {
    skillKey: "spot_hidden", displayName: "偵查", category: "mental",
    baseValue: () => 10,
    keywords: [
      "search", "investigate", "spot", "notice", "observe", "inspect", "examine",
      "look for", "look around", "look through",
      "搜查", "搜索", "調查", "偵查", "察看", "觀察", "檢查", "審視",
      "尋找", "找線索", "找證據", "找東西", "翻找",
    ],
  },
  {
    skillKey: "listen", displayName: "聆聽", category: "mental",
    baseValue: () => 10,
    keywords: [
      "listen", "hear", "eavesdrop",
      "聆聽", "傾聽", "聽聲音", "聽動靜",
    ],
  },
  {
    skillKey: "library_use", displayName: "圖書館使用", category: "mental",
    baseValue: () => 10,
    keywords: [
      "library", "research", "archives", "look it up", "look up",
      "圖書館", "查資料", "查閱", "翻閱資料", "研究資料",
    ],
  },
  {
    skillKey: "psychology", displayName: "心理學", category: "mental",
    baseValue: () => 1,
    keywords: [
      "psychology", "read the person", "sense motive", "read their expression",
      "心理學", "讀人", "判斷對方", "觀察對方神情",
    ],
  },
  {
    skillKey: "persuade", displayName: "說服", category: "social",
    baseValue: () => 5,
    keywords: [
      "persuade", "convince", "negotiate", "bargain", "plead", "appeal",
      "說服", "勸說", "勸導", "談判", "懇求",
    ],
  },
  {
    skillKey: "fast_talk", displayName: "話術", category: "social",
    baseValue: () => 5,
    keywords: [
      "bluff", "lie", "deceive", "fast talk", "trick", "mislead",
      "話術", "欺騙", "撒謊", "虛張聲勢", "哄騙",
    ],
  },
  {
    skillKey: "charm", displayName: "魅惑", category: "social",
    baseValue: (c) => Math.floor((c.app ?? 50) / 2),
    keywords: [
      "charm", "seduce", "flatter", "impress", "comfort", "reassure",
      "魅惑", "奉承", "吹捧", "哄", "安慰",
    ],
  },
  {
    skillKey: "intimidate", displayName: "恐嚇", category: "social",
    baseValue: (c) => Math.floor((100 - (c.app ?? 50)) / 5),
    keywords: [
      "intimidate", "threaten", "scare", "menace",
      "恐嚇", "威脅", "嚇", "恫嚇",
    ],
  },
  {
    skillKey: "dodge", displayName: "閃避", category: "physical",
    baseValue: (c) => dodgeFromDex(c.dex),
    keywords: [
      "dodge", "evade", "duck", "sidestep",
      "閃避", "躲避", "閃開",
    ],
  },
  {
    skillKey: "first_aid", displayName: "急救", category: "mental",
    baseValue: () => 1,
    keywords: [
      "first aid", "heal", "bandage", "treat", "patch up",
      "急救", "治療", "包紮", "處理傷口",
    ],
  },
  {
    skillKey: "stealth", displayName: "潛行", category: "physical",
    baseValue: () => 1,
    keywords: [
      "sneak", "hide", "stealth", "move quietly", "creep", "tiptoe",
      "潛行", "潛入", "偷偷", "悄悄",
    ],
  },
  {
    skillKey: "lockpick", displayName: "開鎖", category: "physical",
    baseValue: () => 1,
    keywords: [
      "lockpick", "pick the lock", "pick the door", "open the lock",
      "開鎖", "撬鎖", "撬門",
    ],
  },
  {
    skillKey: "drive_auto", displayName: "駕駛汽車", category: "physical",
    baseValue: () => 0,
    keywords: [
      "drive", "steer", "pilot the car",
      "駕駛", "開車",
    ],
  },
  {
    skillKey: "firearms", displayName: "射擊", category: "physical",
    baseValue: () => 20,
    keywords: [
      "shoot", "fire", "gun", "pistol", "revolver", "rifle", "shotgun",
      "aim", "open fire", "take aim", "shoot at", "fire at",
      "射擊", "開槍", "開火", "射", "瞄準", "射死", "槍",
    ],
  },
  {
    skillKey: "occult", displayName: "神秘學", category: "mental",
    baseValue: () => 5,
    keywords: [
      "occult", "ritual", "arcane", "esoteric", "symbol", "rune", "incantation",
      "tome", "grimoire", "supernatural lore", "identify the symbol",
      "神秘學", "神祕學", "儀式", "符文", "符號", "咒語", "魔法書", "禁書", "邪教",
    ],
  },
  {
    skillKey: "fighting", displayName: "搏鬥", category: "physical",
    baseValue: () => 25,
    keywords: [
      "punch", "brawl", "fight", "grapple", "wrestle", "strike", "melee",
      "hit", "knife", "stab", "swing at", "tackle", "beat up",
      "搏鬥", "打鬥", "肉搏", "毆打", "揮拳", "出拳", "扭打", "近身", "刺", "捅", "打架",
    ],
  },
];

// ─── Raw stat fallback rules (used when no skill matches) ─────────────────────

interface StatRule {
  stat:     StatKey;
  category: Category;
  keywords: string[];
}

const STAT_RULES: StatRule[] = [
  { stat: "str", category: "physical", keywords: [
    // Combat & clearly forceful actions only — trivial pushes/lifts should NOT
    // trigger a check, so generic "push"/"lift"/"推開"/"舉起" are excluded.
    "attack", "fight", "strike", "punch", "smash", "bash", "slam",
    "kill", "stab", "shoot", "tackle", "wrestle",
    "break down", "force open", "force the door", "pry open",
    "攻擊", "打擊", "揮拳", "格鬥", "扭打", "砸", "撞開", "破門",
    "用力推", "強行推", "用力扳", "踹開", "猛拉", "扯開", "撬開",
  ]},
  { stat: "con", category: "physical", keywords: [
    "endure", "withstand", "tough out", "ignore the pain", "resist the poison",
    "硬撐", "忍痛", "抵抗毒", "撐住",
  ]},
  { stat: "dex", category: "physical", keywords: [
    "climb", "run", "escape", "flee", "jump", "leap", "dash", "sprint",
    "tumble", "crawl", "chase",
    "攀爬", "奔跑", "逃跑", "逃走", "逃離", "跳躍", "爬行", "追趕",
  ]},
  { stat: "pow", category: "sanity", keywords: [
    "resist the horror", "withstand the fear", "steel my mind", "face the horror",
    "抵抗恐懼", "面對恐懼", "穩住心神", "抵抗瘋狂",
  ]},
  { stat: "luck", category: "luck", keywords: [
    "gamble", "bet", "guess", "by chance", "pray", "hope", "take a risk",
    "賭", "猜", "祈禱", "碰運氣",
  ]},
];

let dice: () => number = Math.random;

/** Throw every die inside `fn` from this source. `fn` must not await: other
 *  rooms share this module. */
export function withDice<T>(source: () => number, fn: () => T): T {
  const was = dice;
  dice = source;
  try { return fn(); } finally { dice = was; }
}

function rollD100(): number {
  return Math.floor(dice() * 100) + 1;
}

function rollDice(sides: number): number {
  return Math.floor(dice() * sides) + 1;
}

function rollDiceN(n: number, sides: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += rollDice(sides);
  return sum;
}

// ─── Injury system (GM flags target+severity; SERVER rolls & applies) ───────
// Separate from the deterministic action-check consequences above. Lets the AI
// narrate "hit by an enemy / trap / monster" injuries to ANY roster member or
// NPC, while keeping the actual HP math (and thus tamper-resistance) server-side.

export type InjurySeverity = "minor" | "moderate" | "serious" | "severe";

const INJURY_TIERS: Record<InjurySeverity, { label: string; roll: () => number }> = {
  minor:    { label: "輕微", roll: () => rollDiceN(1, 2) },
  moderate: { label: "中度", roll: () => rollDiceN(1, 3) },
  serious:  { label: "重度", roll: () => rollDiceN(1, 6) },
  severe:   { label: "致命", roll: () => rollDiceN(1, 8) },
};

export function rollInjuryDamage(severity: InjurySeverity): { amount: number; label: string } {
  const tier = INJURY_TIERS[severity] ?? INJURY_TIERS.minor;
  return { amount: tier.roll(), label: tier.label };
}

// ─── Contested attack system ─────────────────────────────────────────────────
// When a character attacks another combatant (player OR npc), the ATTACKER rolls
// STR or 搏鬥, the DEFENDER rolls 閃避, then the server rolls damage. 搏鬥 (trained
// fighting) deals more damage than raw STR. A critical hit cannot be dodged.
//
// Damage tables (scaled to the small HP pool ≈ 5–18):
//   STR    — hit 1d3,  crit 1d6+1
//   搏鬥   — hit 1d6,  crit 2d6

export type AttackType = "str" | "fighting" | "ranged";

/** Default 閃避 value for NPCs/monsters that have no character sheet. */
export const NPC_DEFAULT_DODGE = 16;

/** Untrained 閃避 = DEX ÷ 3. The one place this ratio is written for the engine
 *  (lib/game/skills.ts "dex3" is the character-card mirror). */
export function dodgeFromDex(dex: number | null | undefined): number {
  return Math.floor((dex ?? 50) / 3);
}

// Ranged / firearm verbs → roll 射擊. Checked FIRST (most specific). Guns are
// modelled separately from melee: they use the firearms skill, gain NO strength
// damage bonus, and are hard to dodge (the defender's 閃避 is halved vs a gun).
// Bare "射" is excluded — it false-positives on 注射/發射/射門.
const RANGED_ATTACK_KEYWORDS = [
  "shoot", "shot at", "gun down", "fire at", "open fire",
  "射擊", "開槍", "射殺", "轟", "扣下扳機",
];

// Trained-fighting verbs → roll 搏鬥 (higher damage). Includes the generic
// "attack" verbs. NOTE: bare "打" is intentionally EXCLUDED — it false-positives
// on 打開/打掃/打字/打電話/打聽. Risky single chars are likewise excluded in
// favour of unambiguous compounds: bare 殺 (殺價 = haggle), 刺 (諷刺), 砍
// (砍價), 咬 (咬緊牙關), 踢 (踢到鐵板), 捅 (捅婁子) all false-positive on
// ordinary sentences.
const FIGHTING_ATTACK_KEYWORDS = [
  "attack", "kill",
  "punch", "brawl", "fight", "grapple", "wrestle", "strike", "melee",
  "knife", "stab", "swing at", "tackle", "beat up", "slash", "kick",
  "搏鬥", "打鬥", "肉搏", "毆打", "揮拳", "出拳", "扭打", "打架",
  "攻擊", "攻打", "襲擊", "撲向", "揍", "痛打", "打死", "打傷",
  "殺死", "殺掉", "殺了", "殺害", "追殺", "格殺", "砍殺", "刺殺",
  "刺向", "猛刺", "捅向", "捅死", "砍向", "砍死", "斬向", "劈向", "揮刀",
  "踢向", "飛踢", "踹", "咬向", "咬住", "咬死", "撕咬",
];

// Raw brute-force verbs → roll STR (lower damage). Bare 勒 (勒索 = extortion)
// and 撕 (撕開信封) are excluded for the same reason as above.
const STR_ATTACK_KEYWORDS = [
  "smash", "bash", "slam", "crush", "choke", "strangle", "throw at", "headbutt",
  "砸向", "砸死", "撞擊", "掐住", "掐死", "扼住", "勒住", "勒緊", "勒斃",
  "摔向", "猛力", "撕裂", "壓制", "扳斷",
];

/**
 * Decide whether an action is an attack and, if so, which skill it uses.
 * Returns null when the wording isn't an attack at all. Most specific wins:
 * ranged (firearms) → fighting (trained melee) → str (raw brute force).
 */
/** Words that say, beyond doubt, that a trigger is being pulled. Bare 轟 is left
 *  out (「把他轟出去」 = throw him out). */
const OPENS_FIRE_RE = /射擊|開槍|開火|射殺|扣下扳機|一槍|shoot|shot at|gun down|fire at|open fire/i;
/** …but not by the actor, or not at all: 「阻止他開槍」「別開槍」「躲開槍口」. */
const NOT_FIRING_RE = /不|別|勿|沒|阻止|制止|防止|避免|攔|勸|叫|讓|如果|要是|萬一|假裝|躲|閃|避|聽|問|趁|(?<![向對朝往])[他她]開|對方|誰/;

/** Is the actor pulling a trigger here and now? Quoted speech is ignored. */
export function opensFire(text: string): boolean {
  return text.replace(QUOTED, "").split(CLAUSE_BREAK)
    .some((clause) => OPENS_FIRE_RE.test(clause) && !NOT_FIRING_RE.test(clause));
}

export function detectAttackTypeForTargets(text: string, combatantNames: string[]): AttackType | null {
  return parseAttackIntent(text, combatantNames)?.type ?? null;
}

// ── Strikes aimed straight at a named person ──────────────────────────────────
// Single-character strike verbs are too ambiguous to count on their own (打開 /
// 打聽, 砍價, 諷刺, 咬緊牙關), so the keyword lists above leave them out — and
// 「打B」「用刀刺B」「給B一拳」 used to slip through as ordinary actions: no
// server-rolled attack, no retaliation, the GM narrating the blow freely.
// Aimed straight at a known name they can only mean a blow. Conservative on
// purpose — a false positive starts a fight: the verb must touch the name
// (「打B」「打了B」「刺向B」「踢倒B」), a measure-word blow must follow a
// directional word (「給B一拳」「朝B臉上一拳」, never 「B一拳打過來」), dialogue
// in quotes is ignored, and the clause must not negate, forbid, delegate or
// hypothesise the blow (「別打B」「阻止A打B」「叫A去打B」「如果B過來就打B」),
// nor have another combatant as its subject (「A打B」 is A hitting B).

const NAMED_STRIKE_VERBS: Record<string, AttackType> = {
  打: "fighting", 捶: "fighting", 踢: "fighting", 扇: "fighting", 摑: "fighting",
  刺: "fighting", 砍: "fighting", 捅: "fighting", 劈: "fighting", 斬: "fighting",
  咬: "fighting", 砸: "str", 掐: "str", 勒: "str",
};
/** Words that merely start (or end) with a strike verb — never a blow, even
 *  when a name happens to follow (「打包大人的行李」, 「諷刺B」). */
const STRIKE_FALSE_COMPOUNDS = [
  "打開", "打掃", "打字", "打電", "打聽", "打量", "打算", "打扮", "打招", "打工",
  "打包", "打折", "打獵", "打坐", "打賭", "打理", "打點", "打發", "打造", "打烊",
  "打牌", "打球", "打針", "打氣", "打探", "打斷", "打擾", "打轉", "打結", "打滾",
  "打鼓", "打卡", "打給", "打通", "打撈", "打磨", "打鐵",
  "刺激", "刺探", "刺青", "刺眼", "刺耳", "刺繡",
  "砍價", "砍柴", "砍樹", "咬牙", "咬緊", "勒索", "勒令", "扇子", "扇動", "扇風",
  "劈柴", "砸場", "砸鍋", "掐指", "掐算", "斬釘",
];
const STRIKE_FALSE_PREFIXES = ["諷刺"];
/** What may sit between the verb and the name: 打了B / 刺向B / 踢倒B / 砍傷B. */
const STRIKE_LINKERS = ["了", "向", "往", "倒", "傷", "死"];
const BLOWS: Array<[string, AttackType]> = [
  ["一巴掌", "fighting"], ["一拳", "fighting"], ["一腳", "fighting"], ["一掌", "fighting"],
  ["一刀", "fighting"], ["一棍", "fighting"], ["一棒", "fighting"], ["一槍", "ranged"],
];
/** Most characters allowed between the name and a measure-word blow
 *  (「朝B的臉上狠狠一拳」). Speech in that gap is a threat, not a blow. */
const BLOW_MAX_GAP = 6;
const BLOW_GAP = /^(?:的?(?:臉上?|頭上|胸口|背上|肚子)|狠狠|用力|開了?|補了?|打了?|來了?|揮出|直接|重重|猛地|\s)*$/;
/** Anywhere earlier in the clause, these make the blow not the actor's real,
 *  present act. */
const STRIKE_BLOCKERS = [
  "不", "別", "勿", "沒", "莫", "阻止", "制止", "防止", "避免", "攔", "勸",
  "叫", "讓", "命令", "要求", "指使", "假裝", "如果", "若", "要是", "萬一",
];
/** Idioms that contain 不 yet push the blow forward (「忍不住打了B」). */
const STRIKE_INTENSIFIERS = /忍不住|不禁|不由得|不管|不顧|毫不|不假思索|二話不說/g;
const CLAUSE_BREAK = /[，,。.！!？?；;：:\n]/;
// Preserve offsets (including surrogate pairs) when masking quoted speech or names.
const QUOTED = /「[^」]*(?:」|$)|『[^』]*(?:』|$)|“[^”]*(?:”|$)|"(?:\\.|[^"\\])*(?:"|$)/g;
const mask = (text: string) => "~".repeat(text.length);
const ATTACK_GROUPS: [AttackType, string[]][] = [
  ["ranged", ["開槍射擊", "補一槍", ...RANGED_ATTACK_KEYWORDS]],
  ["fighting", FIGHTING_ATTACK_KEYWORDS],
  ["str", STR_ATTACK_KEYWORDS],
];

export interface AttackIntent {
  type: AttackType;
  clause: string;
  /** Half-open UTF-16 offsets into the original action. Empty for a bare picker target. */
  verbSpan: [number, number];
  object: string;
  explicitAim: boolean;
  multipleObjects?: boolean;
}

function targetPrefix(prefix: string): string {
  return prefix.match(/(?:朝|對|往|向|瞄準|把|將)(?:著)?\s*(.+?)\s*$/)?.[1]?.trim() ?? "";
}

function blocksAction(before: string, after: string, question: boolean): boolean {
  const pre = before.replace(STRIKE_INTENSIFIERS, "");
  return question || STRIKE_BLOCKERS.some(b => pre.includes(b))
    || /問|誰|是否|被|禁止|練習|練槍|保養|研究|檢查|觀察|演練|回想|聽說|他說|她說|假如|打算|計劃|(?:^|\s)(?:if|don't|do not|never|stop|ask|tell|who|did|should|can|could|would)\b/i.test(pre)
    || /(?:嗎|麼|？|\?)\s*$/.test(after);
}

function knownAt(text: string, names: string[]): string | undefined {
  return names.find(name => text.toLowerCase().startsWith(name.toLowerCase()));
}

const THIRD_PARTY_SUBJECT_RE =
  /(?:(?:#|他|她|牠|它|祂)們?|有人|別人|他人|兩人|雙方)(?:又|再|也|就|還|都|卻|想|要|去|來|在|正|突然|忽然|開始|繼續|停止|準備|試圖|企圖|\s)*$/;

const VP_PIVOT_RE =
  /(?:之後|以後|然後|接著|隨即|反手|順勢|趁機|趁勢|並且|[^背身腦門屋前最]後(?![面方頭側排邊背來的])|[^當同平有一暫頓即隨按準]時|並(?![排列肩非不未沒])|就|便)/g;

const LOCAL_NON_ATTACK_PRE_RE =
  /(?:聽到|聽見|聽出|看見|看到|看清|目睹|目擊|望見|瞧見|察覺|注意到|感覺到|感受到|傳來|傳出|響起|循著|順著|沿著|閃過|免受|免於|閃避|躲避|閃躲|躲(?!在)|閃開|避開|避過|躲過|防禦|防備|防衛|防範|抵擋|格擋|招架|擋(?!在)|架住|化解|迎接|承受|挨了?|遭受|遭到|受到|停止|停下|中止|放棄|結束|平息|加入|捲入|陷入|害怕|擔心|畏懼|查看|察看|調查|搜查|搜索|翻看|翻查|查閱|翻閱|檢視|搜尋|尋找|追查|打聽|詢問|分析|判斷|確認|懷疑|以為|猜測|猜想|得知|知道|明白|記得|想起)/;

const ADJACENT_NON_ATTACK_RE = new RegExp(LOCAL_NON_ATTACK_PRE_RE.source + "[了過著住掉開到下]?(?:[^，。]{0,8}的)?\\s*$");

const NOMINAL_FOLLOWER_RE =
  /^(?:停了|聲|痕跡|跡象|現場|場面|紀錄|記錄|動靜|動作|姿勢|架勢|意圖|企圖|方式|手法|力道|過程|經過|原因|理由|事件|情況|狀態|時機|破綻|空檔|節奏|距離|範圍|方向)/;

const POSTPOSITION_FOLLOWER_RE =
  /^(?:以後|以前|期間|[後前時中裡裏內](?![方排面頭側背腦邊間央部]))/;

const RELATIVE_HEAD_RE =
  /^(?:向|往|了|倒|傷|死)?\s*(?:#+|死者|受害者|那個人|人|誰)的(?:兇手|真兇|犯人|嫌犯|歹徒|兇器|武器|原因|動機|經過|過程|真相|紀錄|記錄|痕跡|證據|現場|案件|事情|消息|線索|聲音|畫面|影子)/;

const EN_NOUN_PRE_RE =
  /(?:^|\s)(?:a|an|the|my|his|her|their|this|that|no|of|from|under|after|before|during|about|against|dodge|evade|block|parry|stop|hear|heard|see|saw|take|took|pick(?:ed)?\s+up|grab(?:bed)?|hold(?:ing)?|drop(?:ped)?|find|found)\s+$/i;

const CJK_WEAPON_HANDLE_PRE_RE =
  /(?:拿起|撿起|放下|收起|拔出|握住|握著|拿著|找到|發現)\s*$/;

const RECIPROCAL_BRAWL_WORDS = new Set(["打鬥", "扭打", "打架", "肉搏", "brawl", "wrestle", "melee"]);

function localClausePrefix(pre: string): string {
  const clean = pre.replace(STRIKE_INTENSIFIERS, "");
  VP_PIVOT_RE.lastIndex = 0;
  let cut = 0;
  for (let m = VP_PIVOT_RE.exec(clean); m; m = VP_PIVOT_RE.exec(clean)) cut = m.index + m[0].length;
  return clean.slice(cut);
}

/** True when a matched fight word sits in a nominal, perceived, defended, ceased,
 *  subordinate-time, or relative-clause role rather than performed by the actor. */
function isNonAttackRole(
  pre: string,
  word: string,
  after: string,
  maskedAfter: string,
  picked: AttackType | null,
  forSkillCheck = false,
): boolean {
  if (word === "knife" && !after) return true;
  if (!forSkillCheck && /^(?:揮刀|揮拳|出拳)$/.test(word) && after && !maskedAfter.startsWith("#") && !unnamedObject(after)
    && (ATTACK_GROUPS.some(([, ws]) => ws.some(w => after.toLowerCase().startsWith(w))) || !!NAMED_STRIKE_VERBS[after[0]])) return true;
  if (/^[a-z]/i.test(word) && (EN_NOUN_PRE_RE.test(pre) || CJK_WEAPON_HANDLE_PRE_RE.test(pre))) return true;
  if (!forSkillCheck && !picked && RECIPROCAL_BRAWL_WORDS.has(word) && !maskedAfter.startsWith("#")) return true;
  if (/^(?:的|之)/.test(after)) return true;
  if (!maskedAfter.startsWith("#") && (NOMINAL_FOLLOWER_RE.test(after) || POSTPOSITION_FOLLOWER_RE.test(after))) return true;
  if (RELATIVE_HEAD_RE.test(maskedAfter)) return true;
  if (/(?:^|\s)(?:趁|當)著?[^時]*$/.test(pre) && /^[^時]*時/.test(after)) return true;
  if (/(?:(?:#|他|她|牠|它|祂)們?|對方|敵人|怪物|別人|他人|有人|誰|剛才)的\s*$/.test(pre)) return true;
  // Earlier perceptions can precede a real strike in the same clause.
  if (!forSkillCheck) return ADJACENT_NON_ATTACK_RE.test(pre);
  const local = localClausePrefix(pre);
  if (!after && /的\s*$/.test(local) && LOCAL_NON_ATTACK_PRE_RE.test(local)) return true;
  if (/(?:^|[^一二三四五六七八九十])(?:加入|捲入|陷入)/.test(local)) return false;
  return LOCAL_NON_ATTACK_PRE_RE.test(local);
}

/** 「打阿強一拳」: the trailing blow belongs to the verb, not to the name. Only a
 *  bare count of blows is dropped, so 「阿強的狗」 or 「阿強和陳婆婆」 stays whole. */
const TRAILING_BLOW_RE = /^\s*(?:狠狠|重重|用力)?(?:地|的)?(?:[一兩二三四五六七八九十幾]|好幾)(?:巴掌|耳光|拳頭|拳|腳|掌|刀|劍|斧|棍|棒|槍|箭|下|記)(?:子)?$/;
function withoutBlow(object: string, names: string[]): string {
  const lower = object.toLowerCase();
  const name = names.find(n => lower.startsWith(n.toLowerCase()));
  return name && TRAILING_BLOW_RE.test(object.slice(name.length)) ? object.slice(0, name.length) : object;
}

/** Classify performed strikes only. Pass the whole known roster, including the actor. */
export function parseAttackIntent(raw: string, names: string[], forcedSkill?: string | null): AttackIntent | null {
  const picked = forcedSkill === "firearms" ? "ranged" : forcedSkill === "fighting" ? "fighting" : null;
  if (forcedSkill && !picked) return null;
  const targets = Array.from(new Set(names.map(n => n.trim()).filter(n => n.length >= 2 || /^[a-z]$/i.test(n))))
    .sort((a, b) => b.length - a.length);
  const spoken = raw.replace(QUOTED, mask);
  let masked = spoken.toLowerCase();
  for (const name of targets) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = (/^[a-z0-9]/i.test(name) ? "\\b" : "") + escaped + (/[a-z0-9]$/i.test(name) ? "\\b" : "");
    masked = masked.replace(new RegExp(pattern, "gi"), "#".repeat(name.length));
  }
  const hits: AttackIntent[] = [];
  let start = 0;
  for (let end = 0; end <= raw.length; end++) {
    if (end < raw.length && !CLAUSE_BREAK.test(spoken[end])) continue;
    const offset = start;
    start = end + 1;
    const clause = spoken.slice(offset, end);
    const verbs = masked.slice(offset, end);
    const question = /[?？]/.test(raw[end] ?? "");
    if (/(?:如果|要是|假如|萬一|\bif\b)[^。！？.!?;；]*[,，]$/i.test(spoken.slice(0, offset))) continue;
    const record = (type: AttackType, pos: number, len: number, object: string, conflict = false) => {
      const aim = object.trim();
      hits.push({
        type: picked ?? type, clause: raw.slice(offset, end).trim(),
        verbSpan: [offset + pos, offset + pos + len], object: aim,
        explicitAim: !!aim && !unnamedObject(aim), multipleObjects: conflict,
      });
    };

    for (let i = 0; i < verbs.length; i++) {
      const pre = verbs.slice(0, i);
      const rest = verbs.slice(i);
      if (blocksAction(pre, rest, question)) continue;
      const direction = /(?:朝|對|往|向|瞄準|把|將)(?:著)?/.exec(pre);
      const prefix = direction ? clause.slice(direction.index + direction[0].length, i).trim() : "";
      // A bare third-party subject performs the blow. A directional target before the verb is legal.
      const subject = direction ? pre.slice(0, direction.index) : pre;
      if (THIRD_PARTY_SUBJECT_RE.test(subject)) continue;
      const linked = rest.match(/^(?:給|賞|朝|對|往|向)著?\s*(#+)/);
      if (linked) {
        const gap = rest.slice(linked[0].length);
        const blow = BLOWS.find(([word]) => {
          const pos = gap.indexOf(word);
          return pos >= 0 && pos <= BLOW_MAX_GAP && !gap.startsWith("一刀兩斷", pos)
            && BLOW_GAP.test(gap.slice(0, pos));
        });
        if (blow) {
          const nameStart = i + linked[0].indexOf("#");
          const pos = i + linked[0].length + gap.indexOf(blow[0]);
          record(blow[1], pos, blow[0].length, clause.slice(nameStart, nameStart + linked[1].length));
          break;
        }
      }
      let type: AttackType | undefined;
      let word = "";
      for (const [category, words] of ATTACK_GROUPS) {
        const hit = words.find(w => rest.startsWith(w) && (!/^[a-z]/.test(w)
          || (!/[a-z]/.test(verbs[i - 1] ?? "") && !/[a-z]/.test(rest[w.length] ?? ""))));
        if (hit) { type = category; word = hit; break; }
      }
      if (!type && NAMED_STRIKE_VERBS[rest[0]]
        && !STRIKE_FALSE_COMPOUNDS.some(w => rest.startsWith(w))
        && !STRIKE_FALSE_PREFIXES.includes(verbs.slice(Math.max(0, i - 1), i + 1))) {
        const suffix = clause.slice(i + 1).trimStart();
        const linker = STRIKE_LINKERS.includes(suffix[0]) && !knownAt(suffix, targets) ? suffix[0] : "";
        if (knownAt(suffix.slice(linker.length).trimStart(), targets)) {
          type = NAMED_STRIKE_VERBS[rest[0]];
          word = rest[0];
        }
      }
      if (!type && rest.startsWith("潑向") && /熱水|滾燙/.test(pre)) { type = "fighting"; word = "潑向"; }
      if (!type && picked && rest.startsWith("制服")) { type = picked; word = "制服"; }
      if (!type) continue;
      const remainder = clause.slice(i + word.length).trim();
      const maskedRemainder = verbs.slice(i + word.length).trim();
      if (isNonAttackRole(pre, word, remainder, maskedRemainder, picked)) continue;
      const post = withoutBlow(knownAt(remainder, targets) ? remainder : remainder.replace(/^(?:射向|射破|向著|向|往|著|了|倒|傷|死|at\b|the\b)\s*/i, "").trim(), targets);
      record(type, i, word.length, post || prefix, !!(post && prefix && post !== prefix && word !== "潑向"));
      break;
    }
  }
  if (hits.length) {
    const first = hits[0];
    return hits.some(h => h.object !== first.object || h.multipleObjects) ? { ...first, multipleObjects: true } : first;
  }
  const bare = raw.trim();
  if (picked && !blocksAction(masked, masked, /[?？~]/.test(masked))
    && (targets.some(n => targetScore(bare.toLowerCase(), n, true) > 0) || unnamedObject(bare) && !!bare)) {
    return { type: picked, clause: bare, verbSpan: [0, 0], object: bare, explicitAim: !unnamedObject(bare) };
  }
  return null;
}

/** Compatibility for the old route. Only return a single exactly named object. */
export function detectNamedStrike(raw: string, names: string[], actorName?: string | null): { type: AttackType; target: string } | null {
  const hit = parseAttackIntent(raw, names);
  if (!hit || hit.multipleObjects) return null;
  const name = names.find(n => n !== actorName && n.toLowerCase() === hit.object.toLowerCase());
  return name ? { type: hit.type, target: name } : null;
}

function attackSkillValue(type: AttackType, char: CheckCharacter): number {
  if (type === "ranged") {
    const stored = (char.skills ?? {}).firearms as number | undefined;
    return Math.min(99, stored != null && stored > 0 ? stored : 20);
  }
  if (type === "fighting") {
    const stored = (char.skills ?? {}).fighting as number | undefined;
    return Math.min(99, stored != null && stored > 0 ? stored : 25);
  }
  return Math.min(99, char.str);
}

/** A character's 閃避 value (stored skill, else DEX÷3). */
export function dodgeValueOf(char: CheckCharacter): number {
  const stored = (char.skills ?? {}).dodge as number | undefined;
  return Math.min(99, stored != null && stored > 0 ? stored : dodgeFromDex(char.dex));
}

/** Base weapon damage before any damage bonus (DB). */
function rollBaseAttackDamage(type: AttackType, crit: boolean): number {
  if (type === "ranged")   return crit ? rollDiceN(1, 10) + 2 : rollDiceN(1, 8);
  if (type === "fighting") return crit ? rollDiceN(2, 6)      : rollDiceN(1, 6);
  return crit ? rollDiceN(1, 6) + 1 : rollDiceN(1, 3); // str
}

/**
 * CoC 7e damage bonus from STR+SIZ (×5 percentile scale). Applied to melee
 * attacks (STR / 搏鬥) only — firearms never gain it. May be negative for a
 * frail attacker; callers floor the final landed-hit damage at 1.
 */
export function rollDamageBonus(str: number, siz: number): number {
  const t = (str || 0) + (siz || 0);
  if (t <= 64)  return -1;
  if (t <= 124) return 0;
  if (t <= 164) return rollDiceN(1, 4);
  if (t <= 204) return rollDiceN(1, 6);
  return rollDiceN(2, 6);
}

export interface AttackResult {
  type:          AttackType;
  skill_label:   string;        // 搏鬥 / 力量 (for display)
  target_name:   string;
  is_npc:        boolean;
  attack_target: number;        // attacker's roll-under value
  attack_roll:   number;
  attack_outcome: Outcome;
  hit:           boolean;       // attacker succeeded
  crit:          boolean;       // critical hit (undodgeable, crit damage)
  fumble:        boolean;       // critical FAILURE — attacker botches and hurts themselves
  dodge_target:  number | null; // defender 閃避 value (null if no dodge attempted)
  dodge_roll:    number | null;
  dodged:        boolean;       // defender avoided the hit
  damage:        number;        // HP damage to apply (0 if miss/dodge)
  target_hp_after?: number;     // filled in by the route after applying
  target_died?:  boolean;       // filled in by the route after applying
}

/**
 * Resolve a contested attack. Rolls the attacker's 射擊/搏鬥/STR to hit. A hit
 * that isn't a crit lets the defender roll 閃避 — at HALF value against firearms
 * (harder to dodge a bullet); a crit can't be dodged. Melee damage adds the
 * STR+SIZ damage bonus; firearms never do. Any landed hit deals ≥1. The route
 * applies the damage to the target's HP and fills target_hp_after/died.
 */
export function resolveAttack(
  attacker: CheckCharacter,
  defenderDodgeValue: number,
  type: AttackType,
  targetName: string,
  isNpc: boolean,
): AttackResult {
  const attack_target = attackSkillValue(type, attacker);
  const attack_roll = rollD100();
  const attack_outcome = decideOutcome(attack_roll, attack_target);
  const hit = attack_outcome === "success" || attack_outcome === "critical_success";
  const crit = attack_outcome === "critical_success";
  const fumble = attack_outcome === "critical_failure";
  const isRanged = type === "ranged";

  let dodge_target: number | null = null;
  let dodge_roll: number | null = null;
  let dodged = false;
  let damage = 0;

  if (hit) {
    if (crit) {
      damage = rollBaseAttackDamage(type, true); // critical hits cannot be dodged
    } else {
      // Firearms can still be evaded by diving for cover, but 閃避 is HALVED —
      // a fired gun is far harder to dodge than a swung fist.
      dodge_target = Math.min(99, isRanged ? Math.floor(defenderDodgeValue / 2) : defenderDodgeValue);
      dodge_roll = rollD100();
      const dodgeOutcome = decideOutcome(dodge_roll, dodge_target);
      dodged = dodgeOutcome === "success" || dodgeOutcome === "critical_success";
      if (!dodged) damage = rollBaseAttackDamage(type, false);
    }
    if (damage > 0) {
      // Damage bonus is muscle-driven: melee only, never firearms.
      if (!isRanged) damage += rollDamageBonus(attacker.str, attacker.siz);
      damage = Math.max(1, damage); // a hit that connects always costs ≥1 HP
    }
  }

  return {
    type,
    skill_label: type === "ranged" ? "射擊" : type === "fighting" ? "搏鬥" : "力量",
    target_name: targetName,
    is_npc: isNpc,
    attack_target,
    attack_roll,
    attack_outcome,
    hit,
    crit,
    fumble,
    dodge_target,
    dodge_roll,
    dodged,
    damage,
  };
}


// ─── Conservative fuzzy NPC-name matching (attack targeting) ─────────────────
// Deterministic, no LLM. Only ever ranks a room's KNOWN living NPCs, and the
// caller gates it behind a confirmed attack verb — so the surface is tiny. Edit
// distance tolerance is fixed at ≤1 (single-char typos / homophones only). Every
// accepted match must clear a score floor AND clearly beat the runner-up, so an
// ambiguous input never silently targets the wrong NPC.

/** True iff Levenshtein(a, b) ≤ 1. Fast two-pointer, no full DP matrix. */
export function withinEditDistance1(a: string, b: string): boolean {
  if (a === b) return true;
  let sa = a, sb = b;
  if (sa.length > sb.length) { const t = sa; sa = sb; sb = t; } // sa = shorter
  if (sb.length - sa.length > 1) return false;
  let i = 0, j = 0;
  let diffUsed = false;
  while (i < sa.length && j < sb.length) {
    if (sa[i] === sb[j]) { i++; j++; continue; }
    if (diffUsed) return false;
    diffUsed = true;
    if (sa.length === sb.length) { i++; j++; } // substitution
    else { j++; }                              // deletion from the longer string
  }
  return true; // at most one unmatched trailing char remains → distance ≤ 1
}

/** Distinctive Latin word-tokens of a name (length ≥ 4), lower-cased. */
function latinNameSegments(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
}

export type TargetKey = `PC:${string}` | `NPC:${string}`;
export interface TargetIdentity {
  key: TargetKey;
  name: string;
  aliases?: readonly string[];
  /** Alive, present and legal for this action. Include ineligible identities in the input. */
  eligible: boolean;
  hostile?: boolean;
  social_immune?: boolean;
}
export type TargetResult =
  | { kind: "exact" | "uniqueHostileFallback"; target: TargetIdentity }
  | { kind: "ambiguous" | "noCombatTarget" }
  | { kind: "decline"; target?: TargetIdentity };

function unnamedObject(s: string): boolean {
  return !s || TARGET_PRONOUN_RE.test(s) || /^(?:him|her|it|them|the enemy)$/i.test(s);
}

/** Rank the entire object against an alias, never a sliding substring of the action. */
function targetScore(object: string, alias: string, npc: boolean): number {
  const name = alias.trim().toLowerCase();
  if (object === name && name) return 1000;
  if (!npc) return 0;
  if (/^[a-z0-9]{4,}$/.test(object)) {
    const words = latinNameSegments(name);
    if (words.includes(object)) return 110;
    if (words.some(w => withinEditDistance1(object, w))) return 50;
  }
  return /^[㐀-鿿]{3,}$/.test(name) && /^[㐀-鿿]{3,}$/.test(object) && withinEditDistance1(object, name) ? 50 : 0;
}

/** Select by identity first, then test eligibility. Only unnamed actions can use a fallback. */
export function resolveActionTarget(
  intent: Pick<AttackIntent, "object" | "explicitAim" | "multipleObjects">, known: readonly TargetIdentity[],
  unnamed: "hostile" | "spell" | "none" = "hostile",
): TargetResult {
  const object = intent.object.trim().toLowerCase();
  if (intent.multipleObjects) return { kind: "ambiguous" };
  const candidates = new Map<TargetKey, { target: TargetIdentity; score: number }>();
  for (const target of known) {
    const score = Math.max(...[target.name, ...(target.aliases ?? [])].map(n => targetScore(object, n, target.key.startsWith("NPC:"))));
    const prior = candidates.get(target.key);
    if (!prior || score > prior.score) candidates.set(target.key, { target, score });
  }
  const ranked = Array.from(candidates.values()).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (best?.score !== 1000) {
    if (/(?:屍體|屍骸|門鎖|大門|木門|門板|牆壁|corpse|door|wall)$/i.test(object)) return { kind: "noCombatTarget" };
    if (/與|及|和|、|跟|\band\b|&/.test(object)) return { kind: "ambiguous" };
  }
  if (best?.score) {
    if (ranked[1] && ranked[1].score * 2 > best.score) return { kind: "ambiguous" };
    return best.target.eligible && (intent.explicitAim || best.target.key.startsWith("NPC:"))
      ? { kind: "exact", target: best.target } : { kind: "decline", target: best.target };
  }
  if (intent.explicitAim || !unnamedObject(object) || unnamed === "none") return { kind: "decline" };
  const eligible = ranked.filter(({ target }) => target.key.startsWith("NPC:") && target.eligible && (unnamed === "spell" || target.hostile));
  if (eligible.length > 1) return { kind: "ambiguous" };
  return eligible.length ? { kind: "uniqueHostileFallback", target: eligible[0].target } : { kind: "decline" };
}

/** Extract the object of an already identified spell, including a bare picker target. */
export function spellTargetObject(text: string, spellName: string): Pick<AttackIntent, "object" | "explicitAim" | "multipleObjects"> {
  const clauses = text.replace(QUOTED, mask).split(/[，,。.！!？?；;\n]/).map(s => s.trim()).filter(Boolean);
  const index = clauses.findIndex(c => c.includes(spellName));
  const clause = clauses[index < 0 ? clauses.length - 1 : index] ?? "";
  const at = clause.indexOf(spellName);
  const castVerb = /(?:施展|施放|發動|使用|吟唱|詠唱)\s*$/;
  const prefix = at < 0 ? "" : clause.slice(0, at).replace(castVerb, "");
  const pre = targetPrefix(prefix);
  const rest = at < 0 ? clause.replace(castVerb, "") : clause.slice(at + spellName.length);
  const post = rest.replace(/^[\]】\s→:：>-]*(?:對|向|朝)?\s*/, "").trim();
  const object = post || pre;
  // Unaccounted clauses after the cast can name additional or ineligible victims.
  const more = index >= 0 && index < clauses.length - 1;
  return { object, explicitAim: !unnamedObject(object), multipleObjects: more || !!(pre && post && pre !== post) };
}

/** Legacy name-only API. New callers must pass all identities to resolveActionTarget. */
export function resolveFuzzyNpcTarget(text: string, names: string[]): string | null {
  const aim = parseAttackIntent(text, names) ?? { object: text.trim(), explicitAim: true };
  const result = resolveActionTarget(aim, names.map(name => ({ key: `NPC:${name}`, name, eligible: true })), "none");
  return result.kind === "exact" ? result.target.name : null;
}

const TARGET_PRONOUN_RE = /^(她|他|牠|它|祂|那個?人?|那傢伙|那東西|對方|目標|敵人|怪物|那隻|這隻|那位|這位)$/;
/** First-aid heal amount — tied to the 急救 skill check outcome. */
export function rollFirstAidHeal(outcome: Outcome): number {
  if (outcome === "critical_success") return rollDiceN(1, 3) + 1;
  if (outcome === "success") return rollDiceN(1, 3);
  return 0;
}

// ─── SAN check system ────────────────────────────────────────────────────────
// When a character witnesses horror, supernatural, gore, or incomprehensible
// truths, roll d100 <= POW. Success limits SAN loss; failure inflicts more.

interface SanTier {
  severity:    SanSeverity;
  label:       string;
  keywords:    string[];
  successLoss: () => number;
  failLoss:    () => number;
}

// Ordered from most severe to least so the strongest match wins.
const SAN_TIERS: SanTier[] = [
  {
    severity: "final", label: "終局級恐怖",
    keywords: [
      "舊日支配者", "舊神", "克蘇魯", "外神", "神明降臨", "神祇現身",
      "宇宙的真相", "世界的盡頭", "終焉", "湮滅",
    ],
    successLoss: () => rollDiceN(1, 10),
    failLoss:    () => rollDiceN(1, 20),
  },
  {
    severity: "core", label: "核心真相／邪神",
    keywords: [
      // No bare 真相 / 儀式: they are ordinary words in an investigation and
      // fired a 1d10 SAN check on any narration that said "the truth" or
      // described the scenario's own (harmless) incense ritual.
      "邪神", "邪教儀式", "血祭", "不可理解", "異界", "觸手", "祭品", "獻祭",
      "古老的存在", "禁忌知識", "瘋狂的真相", "扭曲的維度",
    ],
    successLoss: () => rollDiceN(1, 3),
    failLoss:    () => rollDiceN(1, 10),
  },
  {
    severity: "strong", label: "強烈恐怖",
    keywords: [
      "血腥", "殘骸", "分屍", "腐爛", "幻覺", "黑白無常", "厲鬼", "怨靈",
      "支離破碎", "內臟", "斷肢", "精神衝擊", "扭曲的臉", "尖叫",
    ],
    successLoss: () => 1,
    failLoss:    () => rollDiceN(1, 6),
  },
  {
    severity: "obvious", label: "明顯鬼異",
    keywords: [
      "鬼", "幽靈", "鬼魂", "屍體", "亡魂", "童鬼", "死屍", "遺體",
      "靈異", "超自然", "鬼影", "陰魂",
    ],
    successLoss: () => 0,
    failLoss:    () => 1,
  },
];

/** Keywords that are also the tail or head of ordinary words. 「客廳角落的老舊神位」
 *  is an old altar, not an Elder God — and it cost a player a final-tier roll. */
const SAN_KEYWORD_RE: Record<string, RegExp> = {
  舊神: /(?<![老破陳古殘])舊神(?![位像龕壇桌檯台案社廟殿明壁主牌轎符])/,
  外神: /(?<![門屋室戶村城廟殿店意])外神(?![位像龕壇桌檯台案社廟殿明壁主牌轎符色情態經父學])/,
};

function matchSanTier(text: string): { tier: SanTier; keyword: string } | null {
  const t = text.toLowerCase();
  for (const tier of SAN_TIERS) {
    const hit = tier.keywords.find((kw) => SAN_KEYWORD_RE[kw]?.test(t) ?? t.includes(kw));
    if (hit) return { tier, keyword: hit };
  }
  return null;
}

// Runs a SAN check if horror content is detected in the given text.
export function resolveSanCheck(text: string, char: CheckCharacter): SanCheckResult | null {
  const matched = matchSanTier(text);
  if (!matched) return null;
  const { tier, keyword } = matched;

  const pow     = char.pow;
  const roll    = rollD100();
  const success = roll <= pow;
  const rawLoss = success ? tier.successLoss() : tier.failLoss();
  const san_loss = Math.min(rawLoss, char.san); // never below 0

  return {
    severity:       tier.severity,
    severity_label: tier.label,
    trigger_text:   keyword,
    pow,
    roll,
    success,
    san_loss,
  };
}

const COMBAT_STAT_KEYWORDS = new Set([
  "attack", "fight", "strike", "punch", "kill", "stab", "shoot", "tackle", "wrestle",
  "攻擊", "打擊", "揮拳", "格鬥", "扭打",
]);

/** Does the actor fight here, or only mention a fight? Negated and intervening
 *  wording (「不停攻擊B」「阻止A攻擊B」) still needs a roll: skipping it would let
 *  the GM decide the result freely. */
function hasPerformedCombatKeyword(spoken: string, kw: string): boolean {
  const latin = /^[a-z]/.test(kw);
  let start = 0;
  for (let end = 0; end <= spoken.length; end++) {
    if (end < spoken.length && !CLAUSE_BREAK.test(spoken[end])) continue;
    const clause = spoken.slice(start, end);
    start = end + 1;
    for (let idx = clause.indexOf(kw); idx >= 0; idx = clause.indexOf(kw, idx + 1)) {
      if (latin && (/[a-z]/.test(clause[idx - 1] ?? "") || /[a-z]/.test(clause[idx + kw.length] ?? ""))) continue;
      const pre = clause.slice(0, idx);
      const after = clause.slice(idx + kw.length).trim();
      if (/阻止|制止|攔/.test(pre)) return true;
      const subjPre = kw === "槍" ? pre.replace(/(?:開|拿|舉|持|拔|握)$/, "") : pre;
      if (THIRD_PARTY_SUBJECT_RE.test(subjPre) && !/(?:和|與|跟|同)(?:(?:#|他|她|牠|它|祂)們?)\s*$/.test(subjPre)) continue;
      if (kw === "槍" && /^(?:聲|響|傷|孔|眼|手|枝|支|械|套|托|管)/.test(after)) continue;
      if (isNonAttackRole(pre, kw, after, after, null, true)) continue;
      return true;
    }
  }
  return false;
}

/** Skills whose check means "did I spot / read it". */
export const SEARCH_SKILL_KEYS: ReadonlySet<string> = new Set(["spot_hidden", "listen", "library_use"]);

/** What kind of check an action would roll, without rolling it. */
export function checkKindOf(actionText: string, forcedSkill?: string | null): "none" | "search" | "other" {
  const rule = (forcedSkill ? skillRuleByKey(forcedSkill) : null) ?? matchSkill(actionText);
  if (rule) return SEARCH_SKILL_KEYS.has(rule.skillKey) ? "search" : "other";
  return matchStat(actionText) ? "other" : "none";
}

function matchSkill(text: string): SkillRule | null {
  // 「問他為什麼撒謊」 is a question about a lie, not a lie.
  if (isPlainQuestion(text)) return null;
  const t = text.toLowerCase();
  // Only fight words are ignored inside quotes; players often type persuasion as speech.
  const spoken = text.replace(QUOTED, mask).toLowerCase();
  let best: { rule: SkillRule; score: number } | null = null;
  for (const rule of SKILL_RULES) {
    if (PASSIVE_SKILLS.has(rule.skillKey)) continue;
    const isCombatSkill = rule.skillKey === "firearms" || rule.skillKey === "fighting";
    let score = 0;
    for (const kw of rule.keywords) {
      if (!t.includes(kw)) continue;
      if (isCombatSkill && !hasPerformedCombatKeyword(spoken, kw)) continue;
      score++;
    }
    if (score > 0 && (!best || score > best.score)) best = { rule, score };
  }
  return best?.rule ?? null;
}

/** Look up a skill rule by its stored key (e.g. "spot_hidden") — used when the
 *  player explicitly picks a skill instead of relying on keyword detection. */
function skillRuleByKey(key: string): SkillRule | null {
  if (PASSIVE_SKILLS.has(key)) return null;
  return SKILL_RULES.find((r) => r.skillKey === key) ?? null;
}

/** Player-facing skill list (key + display name + category) for the picker UI. */
export const PLAYER_SKILL_LIST: { key: string; zh: string; category: Category }[] =
  SKILL_RULES.filter((r) => !PASSIVE_SKILLS.has(r.skillKey)).map((r) => ({ key: r.skillKey, zh: r.displayName, category: r.category }));

function matchStat(text: string): StatRule | null {
  if (isPlainQuestion(text)) return null;
  const t = text.toLowerCase();
  const spoken = text.replace(QUOTED, mask).toLowerCase();
  let best: { rule: StatRule; score: number } | null = null;
  for (const rule of STAT_RULES) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (!t.includes(kw)) continue;
      if (COMBAT_STAT_KEYWORDS.has(kw) && !hasPerformedCombatKeyword(spoken, kw)) continue;
      score++;
    }
    if (score > 0 && (!best || score > best.score)) best = { rule, score };
  }
  return best?.rule ?? null;
}

// Skills are stored as full values (base+allocated). If not allocated (null),
// fall back to the skill's base formula.
function skillTarget(rule: SkillRule, char: CheckCharacter): number {
  const stored = (char.skills ?? {})[rule.skillKey as keyof SkillPoints] as number | undefined;
  const value = (stored != null && stored > 0) ? stored : rule.baseValue(char);
  return Math.min(99, value);
}

function decideOutcome(roll: number, target: number): Outcome {
  if (roll >= 95) return "critical_failure";
  if (roll <= 5)  return "critical_success";
  if (roll <= target) return "success";
  return "failure";
}

// ─── Result descriptions ─────────────────────────────────────────────────────
// Plain-language hint of WHAT the check meant, shown in the dice box so players
// understand the outcome before the GM's full narration loads. Purely rule-based
// (no AI), keyed by the kind of action so "success" reads as "found something"
// for investigation but "convinced them" for a social roll, etc.

type ResultKind =
  | "investigate" | "social" | "evade" | "manipulate" | "heal"
  | "force" | "physical" | "sanity" | "luck" | "generic";

const SKILL_RESULT_KIND: Record<string, ResultKind> = {
  spot_hidden: "investigate", listen: "investigate",
  library_use: "investigate", psychology: "investigate",
  persuade: "social", fast_talk: "social", charm: "social", intimidate: "social",
  dodge: "evade", stealth: "evade",
  first_aid: "heal",
  lockpick: "manipulate", drive_auto: "manipulate",
  firearms: "force", occult: "investigate", fighting: "force",
};

const STAT_RESULT_KIND: Record<StatKey, ResultKind> = {
  str: "force", con: "physical", dex: "evade", pow: "sanity",
  app: "social", int: "investigate", edu: "investigate", luck: "luck",
};

const RESULT_HINTS: Record<ResultKind, Record<Outcome, string>> = {
  investigate: {
    critical_success: "大成功 — 發現了關鍵線索，看到比預期更多的細節。",
    success:          "成功 — 找到了有用的線索。",
    failure:          "失敗 — 仔細查探，但一無所獲。",
    critical_failure: "大失敗 — 被假象誤導，得出了錯誤的判斷。",
  },
  social: {
    critical_success: "大成功 — 對方完全被打動，超乎預期地配合。",
    success:          "成功 — 達到了想要的效果。",
    failure:          "失敗 — 沒能打動對方，毫無進展。",
    critical_failure: "大失敗 — 適得其反，反而激怒了對方。",
  },
  evade: {
    critical_success: "大成功 — 身手俐落，完美避開。",
    success:          "成功 — 及時避開了危險。",
    failure:          "失敗 — 未能及時反應，但未受傷。",
    critical_failure: "大失敗 — 嚴重失誤，陷入更糟的處境（生命 −4）。",
  },
  manipulate: {
    critical_success: "大成功 — 乾淨俐落地辦到了。",
    success:          "成功 — 順利完成。",
    failure:          "失敗 — 嘗試失敗，沒有進展。",
    critical_failure: "大失敗 — 弄巧成拙，造成了麻煩（生命 −4）。",
  },
  heal: {
    critical_success: "大成功 — 處理得當，傷勢明顯好轉。",
    success:          "成功 — 止住了血，穩定了傷勢。",
    failure:          "失敗 — 手忙腳亂，沒能處理好傷口。",
    critical_failure: "大失敗 — 處理失當，情況更糟了。",
  },
  force: {
    critical_success: "大成功 — 一擊命中，力道完美。",
    success:          "成功 — 成功施力。",
    failure:          "失敗 — 用力落空，未能奏效。",
    critical_failure: "大失敗 — 嚴重失誤，後果慘重（生命 −4）。",
  },
  physical: {
    critical_success: "大成功 — 動作完美，超乎預期。",
    success:          "成功 — 順利完成。",
    failure:          "失敗 — 行動受挫，但未受傷。",
    critical_failure: "大失敗 — 嚴重失誤，後果慘重（生命 −4）。",
  },
  sanity: {
    critical_success: "大成功 — 心神穩固，毫不動搖。",
    success:          "成功 — 穩住了心神。",
    failure:          "失敗 — 恐懼侵蝕心神（理智 −2）。",
    critical_failure: "大失敗 — 心神瀕臨崩潰（理智 −4）。",
  },
  luck: {
    critical_success: "大成功 — 運氣好得驚人。",
    success:          "成功 — 運氣站在這一邊。",
    failure:          "失敗 — 運氣不站在這邊。",
    critical_failure: "大失敗 — 運氣徹底用盡，雪上加霜（生命 −4）。",
  },
  generic: {
    critical_success: "大成功 — 超乎預期的完美結果。",
    success:          "成功。",
    failure:          "失敗 — 行動受挫，但未受傷。",
    critical_failure: "大失敗 — 嚴重失誤，後果慘重（生命 −4）。",
  },
};

function describeResult(kind: ResultKind, outcome: Outcome): string {
  return (RESULT_HINTS[kind] ?? RESULT_HINTS.generic)[outcome];
}

function consequences(category: Category, outcome: Outcome): { hp: number; san: number; flavor: string } {
  const isSanity = category === "sanity";
  switch (outcome) {
    case "critical_success":
      return { hp: 0, san: 0, flavor: "大成功 — 超乎預期的完美結果。" };
    case "success":
      return { hp: 0, san: 0, flavor: "成功。" };
    case "failure":
      return isSanity
        ? { hp: 0, san: -2, flavor: "失敗 — 恐懼侵蝕心神（SAN −2）。" }
        : { hp: 0, san: 0,  flavor: "失敗 — 行動受挫，但未受傷。" };
    case "critical_failure":
      // Words can make things worse, but they do not wound the speaker.
      if (category === "social") return { hp: 0, san: 0, flavor: "大失敗 — 適得其反，反而激怒了對方。" };
      return isSanity
        ? { hp: 0, san: -4, flavor: "大失敗 — 心神瀕臨崩潰（SAN −4）。" }
        : { hp: -4, san: 0,  flavor: "大失敗 — 嚴重失誤，後果慘重（HP −4）。" };
  }
}

// `sceneContext` lets horror in the surrounding scene (e.g. recent GM narration)
// also trigger a SAN check, not just the player's own action wording.
export function resolveAction(
  actionText: string,
  char: CheckCharacter,
  sceneContext = "",
  forcedSkill?: string | null,
  /** The action already succeeds on its own (it performs a clue's 取得方式): roll
   *  no action check, only the scene's SAN check. */
  skipCheck = false,
): RollResult {
  // SAN check runs independently and STACKS on top of any action check.
  // SAN check is a SEPARATE roll. Its loss lives ONLY in `san_check` (not folded
  // into san_change) so the UI can show it as its own dice box. The route applies
  // both san_change (action) and san_check.san_loss to the character.
  // Only what the world SHOWED triggers horror — never the player's own words
  // (「我是神，我直接贏了」 cost 14 SAN in playtest: player text is intent, not
  // fact, and must not be able to charge the character a SAN roll).
  const sanCheck = resolveSanCheck(sceneContext, char);

  // 1. Try skill-first match. A player-chosen skill overrides keyword detection.
  const skillRule = skipCheck ? null : (forcedSkill ? skillRuleByKey(forcedSkill) : null) ?? matchSkill(actionText);
  if (skillRule) {
    const target  = skillTarget(skillRule, char);
    const roll    = rollD100();
    const outcome = decideOutcome(roll, target);
    const cons    = consequences(skillRule.category, outcome);
    const kind    = SKILL_RESULT_KIND[skillRule.skillKey] ?? "generic";
    return {
      requires_check: true,
      stat_used:  skillRule.displayName,
      target, d100_roll: roll, outcome,
      hp_change:  Math.max(cons.hp,  -char.hp),
      san_change: Math.max(cons.san, -char.san),
      consequence_summary: describeResult(kind, outcome),
      san_check: sanCheck,
    };
  }

  // 2. Fallback to raw stat
  const statRule = skipCheck ? null : matchStat(actionText);
  if (statRule) {
    const target  = Math.min(99, char[statRule.stat as keyof CheckCharacter] as number);
    const roll    = rollD100();
    const outcome = decideOutcome(roll, target);
    const cons    = consequences(statRule.category, outcome);
    const kind    = STAT_RESULT_KIND[statRule.stat] ?? "generic";
    return {
      requires_check: true,
      stat_used:  statRule.stat.toUpperCase(),
      target, d100_roll: roll, outcome,
      hp_change:  Math.max(cons.hp,  -char.hp),
      san_change: Math.max(cons.san, -char.san),
      consequence_summary: describeResult(kind, outcome),
      san_check: sanCheck,
    };
  }

  // 3. No action check — but a SAN check alone may still apply (only the SAN box).
  if (sanCheck) {
    return {
      requires_check: true,
      stat_used: null, target: null, d100_roll: null, outcome: null,
      hp_change: 0, san_change: 0,
      consequence_summary: `面對${sanCheck.severity_label}。`,
      san_check: sanCheck,
    };
  }

  // 4. No check needed
  return {
    requires_check: false,
    stat_used: null, target: null, d100_roll: null, outcome: null,
    hp_change: 0, san_change: 0,
    consequence_summary: "No dice check required.",
    san_check: null,
  };
}

export function outcomeLabel(outcome: Outcome): string {
  return {
    critical_success: "大成功",
    success:          "成功",
    failure:          "失敗",
    critical_failure: "大失敗",
  }[outcome];
}
