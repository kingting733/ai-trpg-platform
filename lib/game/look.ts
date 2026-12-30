// 造型: the pictures an investigator is put together from. Cosmetic only —
// nothing here may ever touch a stat, a roll or what the GM is told.
// The pictures live in public/look (1024px) and public/look/s (384px).

export type LookStyle = "b" | "f";
export type LookSlot = "base" | "hair" | "fit" | "face" | "bg";
export interface Look {
  style: LookStyle;
  base: string;
  hair: string | null;
  fit: string | null;
  face: string | null;
  bg: string;
}
type Part = readonly [id: string, zh: string];

const FACE: Record<LookStyle, Part[]> = {
  b: [["uncle", "可靠大叔"], ["plain", "親切青年"], ["rough", "硬漢"], ["round", "圓臉"], ["gaunt", "失眠書生"], ["old", "老紳士"], ["beard", "大鬍子"], ["baby", "娃娃臉"], ["fox", "狐狸眼"], ["sad", "憂鬱"], ["mix", "混血"], ["smirk", "老江湖"], ["base", "冷酷"]],
  f: [["aunt", "沉穩姐姐"], ["plain", "素顏"], ["rough", "硬派"], ["round", "圓臉"], ["gaunt", "失眠"], ["old", "老夫人"], ["baby", "娃娃臉"], ["fox", "狐狸眼"], ["sad", "憂鬱"], ["mix", "混血"], ["bold", "爽朗"], ["base", "冷豔"]],
};
const HAIR: Record<LookStyle, Part[]> = {
  b: [["part", "七三分"], ["buzz", "寸頭"], ["thin", "稀疏灰髮"], ["curly", "捲髮"], ["shag", "亂中長髮"], ["short", "碎短髮"], ["slick", "油頭"], ["long", "黑長髮"], ["silver", "銀髮束"], ["curtain", "中分"], ["pomp", "飛機頭"], ["mullet", "狼尾"], ["spiky", "刺蝟頭"], ["bleach", "染金髮"], ["white", "白髮"]],
  f: [["messy", "亂髮"], ["pixie", "男孩短髮"], ["bun", "灰髮髻"], ["wavy", "大波浪"], ["braids", "雙辮子"], ["bob", "短鮑伯"], ["pony", "高馬尾"], ["fringe", "齊瀏海"], ["lob", "中分直髮"], ["lowpony", "低馬尾"], ["sidebraid", "側辮"], ["twinbuns", "雙丸子頭"], ["wolfred", "紅髮狼尾"], ["perm", "白捲髮"]],
};
const FIT_BOTH: Part[] = [["trench", "偵探風衣"], ["suit", "舊西裝"], ["knit", "補丁毛衣"], ["turtle", "高領毛衣"], ["floral", "花襯衫"], ["leather", "皮外套"], ["denim", "牛仔外套"], ["bomber", "街頭外套"], ["army", "軍外套"], ["vest", "荷官背心"], ["guard", "保安制服"], ["hivis", "工地背心"], ["rain", "黃雨衣"], ["doctor", "醫生白袍"], ["tang", "黑唐裝"], ["taoist", "道士袍"], ["robe", "邪教長袍"]];
const FIT: Record<LookStyle, Part[]> = {
  b: [...FIT_BOTH, ["gown", "長衫"]],
  f: [["qipao", "酒紅旗袍"], ["blouse", "蝴蝶結襯衫"], ["lace", "蕾絲復古裙"], ["tweed", "小香風外套"], ["fur", "毛領大衣"], ["shawl", "流蘇披肩"], ["nurse", "復古護士服"], ...FIT_BOTH],
};
const EXTRA: Part[] = [["glasses", "金絲眼鏡"], ["squareg", "黑框眼鏡"], ["shadesg", "墨鏡"], ["roundg", "圓墨鏡"], ["mask", "黑口罩"], ["gas", "防毒面具"], ["patch", "眼罩"], ["plaster", "OK 繃"], ["bandage", "頭部繃帶"], ["foxmask", "狐狸面具"], ["talisman", "符咒"]];
const BG: Part[] = [["bg_city", "維港夜"], ["wine", "暗紅"], ["gold", "舊金"], ["moss", "墨綠"], ["sand", "米灰"]];

/** `need` = cannot be taken off. */
export const LOOK_SLOTS: { key: LookSlot; zh: string; need?: boolean }[] = [
  { key: "base", zh: "臉", need: true },
  { key: "hair", zh: "髮型" },
  { key: "fit", zh: "衣服" },
  { key: "face", zh: "配件" },
  { key: "bg", zh: "背景", need: true },
];

export function partsFor(slot: LookSlot, style: LookStyle): Part[] {
  switch (slot) {
    case "base": return FACE[style];
    case "hair": return HAIR[style];
    case "fit": return FIT[style];
    case "face": return EXTRA;
    case "bg": return BG;
  }
}

const has = (list: Part[], id: unknown) => list.some((p) => p[0] === id);

/** A look rebuilt from only the known parts, or null when anything is off.
 *  Used on what a client sends AND on what comes back from the database. */
export function cleanLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.style !== "b" && r.style !== "f") return null;
  const style = r.style;
  const out: Record<string, string | null> = {};
  for (const { key, need } of LOOK_SLOTS) {
    const v = r[key] ?? null;
    if (v === null ? need : !has(partsFor(key, style), v)) return null;
    out[key] = v as string | null;
  }
  return { style, ...out } as unknown as Look;
}

type Pair = string | null | [man: string | null, woman: string | null];
/** A ready-made look for each occupation. */
const JOBS: Record<string, { base: Pair; hair: Pair; fit: Pair; face?: Pair; bg: string }> = {
  "記者": { base: ["plain", "mix"], hair: ["short", "lob"], fit: ["denim", "blouse"], face: "squareg", bg: "bg_city" },
  "警探": { base: ["uncle", "rough"], hair: ["part", "pony"], fit: "trench", bg: "bg_city" },
  "大學生": { base: "baby", hair: ["curtain", "braids"], fit: "knit", face: "squareg", bg: "sand" },
  "醫生": { base: ["gaunt", "aunt"], hair: ["slick", "bun"], fit: "doctor", face: "glasses", bg: "moss" },
  "黑幫成員": { base: ["smirk", "mix"], hair: ["pomp", "wavy"], fit: ["floral", "qipao"], face: ["shadesg", null], bg: "gold" },
  "風水師": { base: "old", hair: ["white", "perm"], fit: ["gown", "tang"], face: "roundg", bg: "wine" },
  "退役軍人": { base: "rough", hair: ["buzz", "pixie"], fit: "army", face: "patch", bg: "moss" },
  "YouTuber": { base: ["round", "bold"], hair: ["bleach", "twinbuns"], fit: ["bomber", "tweed"], bg: "sand" },
  "前邪教成員": { base: ["sad", "gaunt"], hair: ["shag", "messy"], fit: "robe", bg: "wine" },
  "賭徒": { base: "fox", hair: ["mullet", "bob"], fit: "vest", bg: "gold" },
  "走私司機": { base: ["beard", "rough"], hair: ["spiky", "wolfred"], fit: "leather", bg: "bg_city" },
};
export const LOOK_JOBS = Object.keys(JOBS);

export function jobLook(occupation: string | null | undefined, style: LookStyle): Look {
  const j = JOBS[occupation ?? ""] ?? JOBS["警探"];
  const pick = (p: Pair | undefined) => (Array.isArray(p) ? p[style === "f" ? 1 : 0] : p ?? null);
  return { style, base: pick(j.base)!, hair: pick(j.hair), fit: pick(j.fit), face: pick(j.face), bg: j.bg };
}

/** Same outfit on the other body. A part that body does not have becomes the
 *  trench coat (clothes) or the one at the same place in its own list. */
export function switchStyle(l: Look, style: LookStyle): Look {
  if (l.style === style) return l;
  const same = (slot: LookSlot, v: string | null) => {
    if (v === null) return null;
    const to = partsFor(slot, style);
    if (has(to, v)) return v;
    if (slot === "fit") return "trench";
    return to[Math.max(0, partsFor(slot, l.style).findIndex((p) => p[0] === v)) % to.length][0];
  };
  return { ...l, style, base: same("base", l.base)!, hair: same("hair", l.hair), fit: same("fit", l.fit) };
}

export function randomLook(style: LookStyle): Look {
  const any = (list: (string | null)[]) => list[Math.floor(Math.random() * list.length)];
  const ids = (s: LookSlot) => partsFor(s, style).map((p) => p[0]);
  return {
    style, base: any(ids("base"))!, hair: any(ids("hair")), fit: any(ids("fit")),
    face: any([...ids("face"), null, null, null, null]), bg: any(ids("bg"))!,
  };
}

/** One drawing that fits every face. */
const SHARED = ["plaster", "bandage", "talisman", "foxmask", "gas"];
const OVER_HAIR = ["foxmask", "talisman"];

/** Picture addresses, bottom layer first. `small` for anything under ~200px. */
export function lookLayers(l: Partial<Look> & { style: LookStyle }, small: boolean): string[] {
  const dir = small ? "/look/s/" : "/look/";
  const order: ("base" | "fit" | "face" | "hair")[] =
    OVER_HAIR.includes(l.face ?? "") ? ["base", "fit", "hair", "face"] : ["base", "fit", "face", "hair"];
  return order.flatMap((k) => {
    const v = l[k];
    if (!v) return [];
    if (SHARED.includes(v)) return [`/look/x_${v}.svg`];
    // Under clothes the shirt is painted black, so its edge never shows.
    return [`${dir}${l.style}_${v}${k === "base" && l.fit ? "_cut" : ""}.webp`];
  });
}
