// Rule-based action resolution — CoC d100 roll-under system.
// Skill-first: match action to a named skill and roll against its full stored
// value. Raw stats are fallbacks only when no skill applies.

import type { SkillPoints } from "@/lib/cards/dice";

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
    "用力推", "強行推", "用力扳", "踹開", "猛拉", "扯開",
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

function rollD100(): number {
  return Math.floor(Math.random() * 100) + 1;
}

function rollDice(sides: number): number {
  return Math.floor(Math.random() * sides) + 1;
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
export function detectAttackType(text: string): AttackType | null {
  const t = text.toLowerCase();
  if (RANGED_ATTACK_KEYWORDS.some((k) => t.includes(k))) return "ranged";
  if (FIGHTING_ATTACK_KEYWORDS.some((k) => t.includes(k))) return "fighting";
  if (STR_ATTACK_KEYWORDS.some((k) => t.includes(k))) return "str";
  return null;
}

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

/**
 * Attack detection for scenes with named combatants. A combatant NAME that
 * contains an attack keyword (殺人犯, 刺青師傅) must not turn every mention of
 * that person into an attack — so all known names are stripped from the text
 * BEFORE the keyword scan. Target resolution still runs on the ORIGINAL text
 * (the name is how the target is found); only detection ignores it.
 */
export function detectAttackTypeForTargets(text: string, combatantNames: string[]): AttackType | null {
  let t = text;
  // Longest first, so 「殺人犯阿強」-style overlapping names strip cleanly.
  for (const name of [...combatantNames].filter(Boolean).sort((a, b) => b.length - a.length)) {
    t = t.split(name).join("");
  }
  return detectAttackType(t);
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
const BLOW_LEADS = ["給", "賞", "朝", "對", "往", "向"];
const BLOWS: Array<[string, AttackType]> = [
  ["一巴掌", "fighting"], ["一拳", "fighting"], ["一腳", "fighting"], ["一掌", "fighting"],
  ["一刀", "fighting"], ["一棍", "fighting"], ["一棒", "fighting"], ["一槍", "ranged"],
];
/** Most characters allowed between the name and a measure-word blow
 *  (「朝B的臉上狠狠一拳」). Speech in that gap is a threat, not a blow. */
const BLOW_MAX_GAP = 6;
const BLOW_GAP_SPEECH = ["說", "講", "喊", "吼", "道", "問", "罵", "威脅", "警告", "嚇"];
/** Anywhere earlier in the clause, these make the blow not the actor's real,
 *  present act. */
const STRIKE_BLOCKERS = [
  "不", "別", "勿", "沒", "莫", "阻止", "制止", "防止", "避免", "攔", "勸",
  "叫", "讓", "命令", "要求", "指使", "假裝", "如果", "若", "要是", "萬一",
];
/** Idioms that contain 不 yet push the blow forward (「忍不住打了B」). */
const STRIKE_INTENSIFIERS = /忍不住|不禁|不由得|不管|不顧|毫不|不假思索|二話不說/g;
const CLAUSE_BREAK = /[，,。.！!？?；;：:\n]/;
const QUOTED = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/g;

/**
 * A strike aimed straight at a named combatant (see the block above).
 * Returns the attack type and the exact name struck, or null. `names` are the
 * combatants the engine knows (roster NPCs, tracked NPCs, player characters);
 * the actor's own name is never a target. Names under 2 characters are ignored
 * — 「打王牌」 must not hit an NPC called 王.
 */
export function detectNamedStrike(
  rawText: string,
  names: string[],
  actorName?: string | null,
): { type: AttackType; target: string } | null {
  const targets = Array.from(new Set(names.filter((n) => n && n.length >= 2 && n !== actorName)))
    .sort((a, b) => b.length - a.length);
  if (targets.length === 0) return null;
  // Dialogue is speech, not action: 對B說「我要打你」.
  const text = rawText.replace(QUOTED, "，");

  const nameAt = (i: number): string | null => {
    while (text[i] === " ") i++;
    return targets.find((n) => text.startsWith(n, i)) ?? null;
  };
  const blocked = (i: number): boolean => {
    let start = i;
    while (start > 0 && !CLAUSE_BREAK.test(text[start - 1])) start--;
    const before = text.slice(start, i).replace(STRIKE_INTENSIFIERS, "");
    if (STRIKE_BLOCKERS.some((b) => before.includes(b))) return true;
    // Someone else is the subject: 「A打B」「A又打B」.
    const subject = before.replace(/[又再也就還想要去來便\s]+$/, "");
    return targets.some((n) => subject.endsWith(n));
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // 「打B」「打了B」「刺向B」「踢倒B」
    const verbType = NAMED_STRIKE_VERBS[ch];
    if (verbType) {
      const rest = text.slice(i);
      const pre = text.slice(Math.max(0, i - 1), i + 1);
      if (!STRIKE_FALSE_COMPOUNDS.some((c) => rest.startsWith(c)) && !STRIKE_FALSE_PREFIXES.includes(pre)) {
        let j = i + 1;
        while (text[j] === " ") j++;
        const target = nameAt(j) ?? (STRIKE_LINKERS.includes(text[j]) ? nameAt(j + 1) : null);
        if (target && !blocked(i)) return { type: verbType, target };
      }
    }

    // 「給B一拳」「賞B一巴掌」「朝B的臉上狠狠一拳」「向B開了一槍」
    if (BLOW_LEADS.includes(ch)) {
      const target = nameAt(i + 1) ?? (text[i + 1] === "著" ? nameAt(i + 2) : null); // 朝著B / 對著B
      if (target) {
        const after = text.slice(text.indexOf(target, i + 1) + target.length);
        const clauseEnd = after.search(CLAUSE_BREAK);
        const clause = clauseEnd === -1 ? after : after.slice(0, clauseEnd);
        for (const [blow, type] of BLOWS) {
          const at = clause.indexOf(blow);
          if (at === -1 || at > BLOW_MAX_GAP) continue;
          const gap = clause.slice(0, at);
          if (BLOW_GAP_SPEECH.some((w) => gap.includes(w))) continue;
          if (clause.startsWith("一刀兩斷", at)) continue;
          if (!blocked(i)) return { type, target };
        }
      }
    }
  }
  return null;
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

/** Score how strongly an action text refers to one NPC name. 0 = no match. */
function scoreNpcNameMatch(actionLower: string, name: string): number {
  const n = name.trim().toLowerCase();
  if (!n) return 0;

  // Tier 1 — full name appears verbatim (case-insensitive).
  if (n.length >= 2 && actionLower.includes(n)) return 1000 + n.length;

  let best = 0;

  // Tier 2 — a distinctive Latin word-segment appears (e.g. surname alone).
  for (const seg of latinNameSegments(name)) {
    if (actionLower.includes(seg)) best = Math.max(best, 100 + seg.length);
  }

  // Tier 3 — single-char typo / homophone (distance ≤ 1).
  //   Latin: compare word tokens of comparable length.
  const latinUnits = [n.replace(/[^a-z0-9]/g, ""), ...latinNameSegments(name)].filter((u) => u.length >= 4);
  if (latinUnits.length) {
    const tokens = actionLower.split(/[^a-z0-9]+/).filter(Boolean);
    for (const unit of latinUnits) {
      for (const tok of tokens) {
        if (Math.abs(tok.length - unit.length) <= 1 && withinEditDistance1(tok, unit)) {
          best = Math.max(best, 50);
        }
      }
    }
  }
  //   CJK: slide a window (name length ±1) over Han runs of the action.
  const cjk = name.replace(/[^㐀-鿿]/g, "");
  if (cjk.length >= 2) {
    const runs = actionLower.match(/[㐀-鿿]+/g) ?? [];
    for (const run of runs) {
      for (const wl of [cjk.length, cjk.length - 1, cjk.length + 1]) {
        if (wl < 2) continue;
        for (let i = 0; i + wl <= run.length; i++) {
          if (withinEditDistance1(run.slice(i, i + wl), cjk)) { best = Math.max(best, 50); break; }
        }
      }
    }
  }

  return best;
}

/**
 * Resolve which known NPC an attack action refers to, tolerating single-char
 * typos and distinctive partial/nickname mentions. Returns null when nothing
 * clears the floor OR when the top two candidates are too close to call (so an
 * ambiguous input never guesses). Candidates should already be filtered to
 * LIVING NPCs by the caller.
 */
export function resolveFuzzyNpcTarget(actionText: string, candidateNames: string[]): string | null {
  const action = actionText.trim().toLowerCase();
  if (!action || candidateNames.length === 0) return null;

  const MIN_SCORE = 50;
  const scored = candidateNames
    .map((name) => ({ name, score: scoreNpcNameMatch(action, name) }))
    .filter((s) => s.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  const [best, second] = scored;
  // Ambiguity guard: the winner must clearly beat the runner-up.
  if (second && best.score < second.score * 2) return null;
  return best.name;
}

/** What a GM-flagged NPC injury's `target` refers to. */
export type InjuredNpcMatch =
  | { kind: "known"; name: string }
  /** Shares nothing with any known NPC — a GM-invented one; track it fresh. */
  | { kind: "new" }
  /** Looks like a known NPC but can't be pinned to exactly one — skip it. */
  | { kind: "ambiguous" };

/**
 * Map a GM injury target onto the NPCs the room already knows (roster names +
 * names tracked in npc_states). State is keyed by EXACT name, so 「婆婆」 for
 * 陳婆婆 used to open a second HP pool — two of the same NPC, and an
 * npc_dead:陳婆婆 ending that never fires.
 *
 * Conservative: exact (case-insensitive) match, else a UNIQUE containment
 * (「婆婆」⊂「陳婆婆」, 「陳婆婆的鬼魂」⊃「陳婆婆」). No typo/one-char-off guessing —
 * on 2-char names that would turn a GM-invented 「老伯」 into 王伯. Anything
 * that still shares a 2-char chunk / distinctive word with a known name is
 * ambiguous (better no damage than damage on the wrong NPC or a duplicate).
 */
export function matchInjuredNpc(target: string, knownNames: string[]): InjuredNpcMatch {
  const t = target.trim().toLowerCase();
  if (!t) return { kind: "ambiguous" };
  const names = Array.from(new Set(knownNames.map((n) => n.trim()).filter(Boolean)));

  const exact = names.find((n) => n.toLowerCase() === t);
  if (exact) return { kind: "known", name: exact };

  const contained = names.filter((n) => {
    const nl = n.toLowerCase();
    return t.length >= 2 && nl.length >= 2 && (nl.includes(t) || t.includes(nl));
  });
  if (contained.length === 1) return { kind: "known", name: contained[0] };
  if (contained.length > 1) return { kind: "ambiguous" };

  const sharesChunk = names.some((n) => {
    const nl = n.toLowerCase();
    for (const run of nl.match(/[㐀-鿿]+/g) ?? []) {
      for (let i = 0; i + 2 <= run.length; i++) if (t.includes(run.slice(i, i + 2))) return true;
    }
    return latinNameSegments(n).some((seg) => t.includes(seg));
  });
  return sharesChunk ? { kind: "ambiguous" } : { kind: "new" };
}

/**
 * Guard for the "sole candidate present → use them" fallback that attacks and
 * targeted spells share. That fallback exists for UNNAMED targets ("attack
 * her", a bare cast with one creature in the room). It must never fire when
 * the player explicitly named someone who is NOT a valid target here — that
 * turned 「萎縮術 → 郭一山」 into a burn on the only NPC standing nearby.
 *
 * Returns the known name the action mentions that is not among `candidates`
 * (so the caller can say WHO could not be targeted), or null when the text
 * names nobody outside the candidate set.
 */
export function findNamedNonCandidate(
  actionText: string,
  candidates: string[],
  knownNames: string[]
): string | null {
  const text = actionText.trim();
  if (!text) return null;
  const cand = new Set(candidates);
  // Longest names first so 「林秀瑤」 is reported rather than a 2-char prefix
  // some other roster entry happens to share.
  const others = Array.from(new Set(knownNames))
    .filter((n) => n && n.trim().length >= 2 && !cand.has(n))
    .sort((a, b) => b.length - a.length);
  return others.find((n) => text.includes(n)) ?? null;
}

const TARGET_PRONOUN_RE = /^(她|他|牠|它|祂|那個?人?|那傢伙|那東西|對方|目標|敵人|怪物|那隻|這隻|那位|這位)$/;
const TARGET_VERB_RE = /(攻擊|打|揍|殺|射|砍|刺|踢|撞|施展|施放|發動|使用|吟唱|唸|念|詠唱|唱誦|對|向|朝|把|將|搜|查|看|問|說|走|去|進|退|逃)/;

/**
 * True when the action reads as nothing but a name — 「郭一山」, "Reyes" —
 * with no verb and no pronoun. Such a turn is naming a target; if nobody
 * present matched it, the right answer is to decline, not to pick whoever
 * happens to be the only creature in the scene. A pronoun (「她」) or a verb
 * phrase (「施放」) is NOT a bare name and may still use the fallback.
 */
export function isBareNameLike(actionText: string): boolean {
  const text = actionText.trim();
  if (!text || text.length > 8) return false;
  if (TARGET_PRONOUN_RE.test(text)) return false;
  if (TARGET_VERB_RE.test(text)) return false;
  // Han (same range the name scorer uses), Latin letters, digits, and the
  // separators that appear inside names. No `u` flag: tsc checks at ES5.
  return /^[㐀-鿿A-Za-z0-9·・.\-\s]+$/.test(text);
}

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

function matchSanTier(text: string): { tier: SanTier; keyword: string } | null {
  const t = text.toLowerCase();
  for (const tier of SAN_TIERS) {
    const hit = tier.keywords.find((kw) => t.includes(kw));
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

/** Skills whose check means "did I spot / read it". */
export const SEARCH_SKILL_KEYS: ReadonlySet<string> = new Set(["spot_hidden", "listen", "library_use"]);

/** What kind of check an action would roll, without rolling it. */
export function checkKindOf(actionText: string, forcedSkill?: string | null): "none" | "search" | "other" {
  const rule = (forcedSkill ? skillRuleByKey(forcedSkill) : null) ?? matchSkill(actionText);
  if (rule) return SEARCH_SKILL_KEYS.has(rule.skillKey) ? "search" : "other";
  return matchStat(actionText) ? "other" : "none";
}

function matchSkill(text: string): SkillRule | null {
  const t = text.toLowerCase();
  let best: { rule: SkillRule; score: number } | null = null;
  for (const rule of SKILL_RULES) {
    if (PASSIVE_SKILLS.has(rule.skillKey)) continue;
    let score = 0;
    for (const kw of rule.keywords) {
      if (t.includes(kw)) score++;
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
  const t = text.toLowerCase();
  let best: { rule: StatRule; score: number } | null = null;
  for (const rule of STAT_RULES) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (t.includes(kw)) score++;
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
