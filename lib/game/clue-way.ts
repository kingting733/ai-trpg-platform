// Reading a clue's 取得方式, and telling whether the player's own words carry it
// out. Pure text: no map, no game state (see locations.ts for those).
//
// A 取得方式 can offer several WAYS (「把舊會員卡拿給周秀蘭看，向她拿第一張收據；
// 或查看購物車的座位」). Read as one phrase it produced an "object" nobody ever
// types (「收據，或在自助結帳機結帳」), so the clue could not be picked up at all.

/** Quoted speech: what a character SAYS is never what they do. */
export const stripSpeech = (s: string) =>
  s.replace(/「[^」]*(?:」|$)|『[^』]*(?:』|$)|“[^”]*(?:”|$)|"[^"]*(?:"|$)/g, " ");

const CLUE_VERB_RE = /^(?:用手電筒|仔細|小心|認真|先)*(?:看清楚|查看|翻看|翻查|翻找|翻開|翻閱|搜查|搜索|檢查|觀察|閱讀|細看|細讀|細查|撿起|拾起|拿起|拿走|拿取|取下|取走|取得|取出|撬開|打開|掀開|掀起|搬開|轉動|接過|收下|向|照|找|翻|看|讀|搜|撿|拿|取|撬|查)+/;
const CLUE_PLACE_RE = /^.{1,4}?[上下旁邊後前裡內中](?=.{2,}$)/;
/** Verbs that can sit in the middle of a phrase: the object is what follows. */
const INNER_VERB_RE = /^.*(?:打開|開啟|撬開|解開|搖動|追蹤|取出|刷進|放進|插進|直視)(?=.{2,}$)/;
const NOT_A_THING_RE = /^(?:用|把|將|在|趁|等|沿|依|進入|接待|直視)/;

/** 取得方式 without its closing full stop: 「翻查日結簿。」 made the object
 *  「日結簿。」, which no player ever types. */
export function plainHow(how: string | undefined): string {
  return (how ?? "").trim().replace(/[。．.!！?？…；;，,\s]+$/, "");
}

/** The thing a phrase acts on, e.g. 撿起湖邊的殘頁 → 殘頁. "" if none. */
function thingIn(phrase: string): string {
  const s = phrase.trim();
  const tail = s.split(/[的之]/).pop()!.trim();
  const noVerb = (tail === s ? s.replace(CLUE_VERB_RE, "") : tail).replace(INNER_VERB_RE, "").trim();
  const noPlace = noVerb.replace(CLUE_PLACE_RE, "").trim();
  const obj = noPlace.length >= 2 ? noPlace : noVerb;
  return obj.length >= 2 && !/^(?:地方|東西|位置|角落|四周|附近)$/.test(obj) ? obj : "";
}

export interface ClueWay {
  /** This way's own wording, without the round note. */
  text: string;
  /** touch = handle the thing itself; ask = get it from somebody; use = do
   *  something with a fixture (「在自助結帳機結帳」). */
  kind: "touch" | "ask" | "use";
  object: string;
  /** The object with where it is, as scenery. "" when it is not in plain sight. */
  phrase: string;
  /** ask: from whom or where, as written (「第五個人」「神位」). */
  from: string;
  /** ask: what is shown or handed over first. */
  show: string;
  /** The first step alone (「把舊會員卡拿給周秀蘭看」), when there is one. */
  showText: string;
  /** use: the act. */
  act: string;
  /** What it has to be done with (密碼). */
  tool: string;
  /** Prying: never without a passed check. */
  force: boolean;
  steps: number;
  fromRound: number;
  /** Only while the person named is somewhere else. */
  whileAway: boolean;
}

const ASK_RE = /^(?:向|跟|同|從|問|請|叫|說服)(.+?)(?:索取|索討|拿取|取下|拿回|取得|取回|交出|要回|拿|要|取|借|討|問|說|交)(.*)$/;
const SHOW_FIRST_RE = /^(?:把|將|拿著?|帶著?|用)(.+?)(?:拿給|遞給|交給|還給|拿|遞|交|攤|展示|出示|還|送|給|與|跟|和|向|對)/;
const USE_RE = /^(?:在|到|去)(.{2,12}?)(結帳|付款|刷卡)$/;

function readWay(raw: string): ClueWay | null {
  let fromRound = 0;
  let text = raw.replace(/[（(]([^）)]*)[）)]/g, (whole, inner: string) => {
    const r = inner.match(/第\s*(\d+)\s*回合\s*(?:起|後|之後|以後|開始)/);
    if (!r) return whole;
    fromRound = Number(r[1]);
    return "";
  }).trim();
  if (!text) return null;
  const when = text.match(/^(?:在|趁|等)([^，,]*?)(?:之後|以後|的時候|時|後(?![方面門室台]))[，,]?(?=.{3,}$)/);
  const whileAway = !!when && /去|離開|不在|走/.test(when[1]);
  const act = when ? text.slice(when[0].length) : text;
  const clauses = act.split(/[，,。；;]/).map((c) => c.trim().replace(/^(?:再|然後|接著|並)/, "")).filter(Boolean);
  if (!clauses.length) return null;
  const last = clauses[clauses.length - 1];
  const way: ClueWay = {
    text, kind: "touch", object: "", phrase: "", from: "", show: "", showText: "", act: "", tool: "",
    force: /撬/.test(act), steps: clauses.length, fromRound, whileAway,
  };
  const ask = last.match(ASK_RE);
  // 「…，再從手指上取下婚戒」 is one more step at a place, not a person asked.
  if (ask && !(clauses.length > 1 && last.startsWith("從"))) {
    way.kind = "ask";
    way.from = ask[1].trim();
    way.object = thingIn(ask[2]) || (ask[2].trim().length === 1 ? ask[2].trim() : thingIn(last));
    const first = clauses.length > 1 ? clauses[0].match(SHOW_FIRST_RE) : null;
    if (first) {
      way.show = thingIn(first[1]);
      way.showText = clauses[0].replace(/(?:之後|後)$/, "");
    }
    return way;
  }
  const use = last.match(USE_RE);
  if (use) return { ...way, kind: "use", object: thingIn(use[1]), act: use[2] };
  const withTool = last.match(/^用(.+?)(?:打開|開啟|解開)/);
  if (withTool && !/手電筒|手$/.test(withTool[1])) way.tool = thingIn(withTool[1]);
  way.object = thingIn(last) || clauses.map(thingIn).filter(Boolean).pop() || "";
  // Several steps means the thing is under or inside something first.
  if (clauses.length === 1 && !when) {
    const phrase = last.replace(CLUE_VERB_RE, "").trim();
    way.phrase = NOT_A_THING_RE.test(phrase) || INNER_VERB_RE.test(phrase) ? way.object : phrase;
  }
  return way;
}

const cache = new Map<string, ClueWay[]>();

/** Every way a 取得方式 offers, in the creator's order. */
export function clueWays(how: string | undefined): ClueWay[] {
  const h = plainHow(how);
  if (!h) return [];
  let ways = cache.get(h);
  if (!ways) {
    ways = h.split(/[；;，,、]\s*或(?:者|是)?/).map(readWay).filter((w): w is ClueWay => !!w);
    if (cache.size > 2000) cache.clear();
    cache.set(h, ways);
  }
  return ways;
}

/** Does the text name this object — in full, or by the tail of a long name
 *  (「工具箱」 for 維修工具箱)? 0 = no; higher = closer. */
export function nameScore(text: string, obj: string): number {
  if (!obj) return 0;
  if (text.includes(obj)) return 100 + obj.length;
  if (obj.length < 4) return 0;
  return text.includes(obj.slice(-3)) ? 3 : text.includes(obj.slice(-2)) ? 2 : 0;
}
export const namesObject = (text: string, obj: string): boolean => nameScore(text, obj) > 0;

/** The words by which a thing would be recognised: its name, and the short tail
 *  everybody uses for it (員工門卡 → 門卡). */
export function nameWords(name: string): string[] {
  return name.split(/[：:（(]/)[0].split(/[的之]/).slice(-1)
    .map((n) => n.replace(/[《》〈〉「」『』\s]/g, ""))
    .flatMap((n) => (n.length >= 4 ? [n, n.slice(-2)] : n.length >= 2 ? [n] : []))
    .filter((n) => !/^(?:原本|內容|東西|部分|背面|正面)$/.test(n)); // everyday words, not names
}

// ── What the player says they do ─────────────────────────────────────────────

// 別 is "don't" only on its own: 特別、分別、辨識… 「特別是最舊的那張」 is not a refusal.
const REFUSE_RE = /不要|不去|不想|不看|不拿|不碰|不理|不給|不讓|不交|不還|不收|(?<!會)不會|(?<!有)沒有|還沒|並未|假裝|如果|要是|假如|唔好|唔去|唔理|唔要|(?<![特個分辨識判鑑區告道臨性類級班派差有送永惜])別(?![針墅緻人處的樣類])/;
const SPEAK_RE = /問|叫|請|告訴|說(?!明)|講|談|打聽/;
const TOUCH_RE = /走近|靠近|行近|撿|拾|拿|取|執|攞|看|睇|望|查|翻|讀|閱|照|搜|撬|打開|掀|撕|摸|檢|觀察|研究|收起|收下|接過|帶走|抄|拍|pick|take|grab|read|look|examin|inspect|search|open/i;
/** Prying needs an attempt to get it OPEN; looking at a safe is just looking. */
const FORCE_RE = /撬|打開|弄開|扳開|拉開|強行|破壞|砸|開(?=保險|鎖|櫃|抽屜|門|鐵)/;
const TAKE_RE = /拿|接過|接下|收下|收起|收好|取|撕|撿|拾|翻|給我的|給我們的/;
const ROB_RE = /搶|偷|奪/;
const GIVE_ME_RE = /給我|給我們|交出|借我|還我|拿出來|交給|拿給|遞給|借來/;
const NOT_THEM_RE = /我|自己|大家|隊友|同伴|夥伴|其他人|別人|所有人/;
const PERSON_RE = /(?:她|他|對方|人|婆|公|伯|叔|姨|嬸|姐|姊|妹|哥|弟|爺|奶|員|店長|經理|老闆|老板|先生|小姐|女士|太太|師傅|醫生|護士|保全|警衛|主管|女孩|男孩|少女|少年)們?$/;

export interface PlayerWords {
  /** Things done, clause by clause: no speech, no refusals. */
  clauses: { text: string; question: boolean }[];
  whole: string;
}

export function playerWords(raw: string): PlayerWords {
  const text = stripSpeech(raw.trim()).replace(/(說|道|問|喊|告訴[^，,：:]{1,6})\s*[:：][^。！？!?\n]*/g, "$1");
  const clauses = (text.match(/[^，,。．；;：:！!？?\n]+[？?]?/g) ?? [])
    .map((c) => ({ text: c.replace(/[？?]$/, "").trim(), question: /[？?]$|[嗎呢]\s*[？?]?$/.test(c.trim()) }))
    .filter((c) => c.text && !REFUSE_RE.test(c.text));
  return { clauses, whole: clauses.map((c) => c.text).join("，") };
}

/** Who can be meant by the person a sentence is addressed to. */
export interface People {
  /** Holds the thing; "" when the 取得方式 names nobody on the roster. */
  holder: string;
  /** Other characters, players' investigators included. */
  others: string[];
  /** The holder is the only NPC standing here, so 「她」「店員」 can only be them. */
  holderAlone: boolean;
}

function isHolder(raw: string, who: People): boolean {
  const t = raw.replace(/(?:看|瞧|過目|面前|眼前|前面|手上|手裡|手中|身上).*$/, "").trim();
  if (!who.holder || !t) return false;
  if (t.includes(who.holder) || (who.holder.length === 3 && t.includes(who.holder.slice(1)))) return true;
  if (NOT_THEM_RE.test(t) || who.others.some((n) => t.includes(n))) return false;
  return who.holderAlone && PERSON_RE.test(t);
}

const targets = (text: string, patterns: RegExp[]): string[] =>
  patterns.flatMap((re) => { const m = text.match(re); return m ? [m[1]] : []; });
const TO_WHOM = [
  /(?:拿|遞|交|還|送|丟|放|攤|擺|亮|推)[^，]{0,12}?(?:給|到|在)(.{1,10})/,
  /給(.{1,8}?)(?:看|瞧|過目|檢查)/, /讓(.{1,8}?)看/,
  /(?:向|對|跟|與|和|同)(.{1,8}?)(?:出示|展示|對質|攤牌)/, /(?:質問|逼問)(.{1,8})/,
];
const FROM_WHOM = [
  /(?:向|跟|同|找|從)(.{1,8}?)(?:那裡|手上|手中)?(?:拿|要|借|討|索|取|接)/,
  /(?:問|請|叫|要求|要|求|拜託|讓|逼|命令|勸)(.{1,8}?)(?:把|將|交|給|借|還|拿|能|可)/,
];

/** 「自己手上的收據」 is something they already have. */
const maskOwn = (s: string) => s.replace(/(?:自己|(?<![給交還])我)(?:手上|手裡|手中|身上|口袋裡?|包包裡?)?的(?:(?![去來拿刷放給看])[^，]){0,8}/g, " ");
const maskAll = (s: string, names: string[]) => names.reduce((t, n) => (n.length >= 2 ? t.split(n).join(" ") : t), s);

/** How surely these words carry out this way: 0 = they do not. `held` = names of
 *  things already in the bag, which are not what is being picked up now. */
export function wayScore(way: ClueWay, said: PlayerWords, people: People, held: string[], itemName = ""): number {
  // Somebody without a name on the roster, or a place (「從神位取香」).
  const who = people.holder || !way.from ? people : { ...people, holder: way.from };
  if (said.whole.includes(way.text) || (way.showText && said.whole.includes(way.showText))) return 300;
  const clean = said.clauses.map((c) => ({ ...c, text: maskOwn(maskAll(c.text, held)) }));

  if (way.kind === "use") {
    const c = clean.find((x) => !x.question && !SPEAK_RE.test(x.text) && namesObject(x.text, way.object));
    return c && maskAll(c.text, [way.object, way.object.slice(-3)]).includes(way.act) ? 200 : 0;
  }

  if (way.kind === "ask") {
    const objScore = (t: string) => Math.max(nameScore(t, way.object), nameScore(t, itemName));
    for (let i = 0; i < clean.length; i++) {
      const c = clean[i];
      // Handing them what they were waiting to see.
      if (way.show && !c.question) {
        const other = held.filter((n) => !n.includes(way.show));
        const own = (t: string) => maskAll(t, other).replace(/(?:自己|我)的(?=[^，]{2,4})/g, (m, at: number, all: string) =>
          all.slice(at + m.length).startsWith(way.show) ? "" : "\n").replace(/\n[^，]{0,6}/g, " ");
        const here = own(said.clauses[i].text);
        const before = i > 0 && !said.clauses[i - 1].question ? own(said.clauses[i - 1].text) : "";
        if ((namesObject(here, way.show) || namesObject(before, way.show)) &&
          targets(said.clauses[i].text, TO_WHOM).some((t) => isHolder(t, who))) return 200;
      }
      const score = objScore(c.text);
      if (!score || ROB_RE.test(c.text)) continue;
      // Asking for it IS the way to get what somebody holds.
      if (targets(c.text, [FROM_WHOM[0]]).some((t) => isHolder(t, who))) return 100 + score;
      if (GIVE_ME_RE.test(c.text) && targets(c.text, [FROM_WHOM[1]]).some((t) => isHolder(t, who))) return 100 + score;
      // Taking what the story has just had them hold out.
      if (way.object.length >= 2 && !c.question && !SPEAK_RE.test(c.text) && TAKE_RE.test(c.text) &&
        !who.others.some((n) => c.text.includes(n)) && !targets(c.text, TO_WHOM).some((t) => !NOT_THEM_RE.test(t))) return score;
    }
    return 0;
  }

  // Touch. A way with several steps is only done by doing it as written.
  if (way.steps > 1 || !way.object) return 0;
  if (way.tool) return 0; // whether they really have the code is for the story to say
  let touching = false;
  for (const c of clean) {
    if (c.question) continue;
    const rest = maskAll(c.text, [way.object]);
    if (SPEAK_RE.test(rest)) continue;
    touching ||= (way.force ? FORCE_RE : TOUCH_RE).test(c.text);
    const score = nameScore(c.text, way.object);
    if (score && touching) return score;
  }
  return 0;
}
