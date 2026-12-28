// Asking is free. A roll is for changing somebody's mind: lying to them, talking
// them into something, scaring them. What an NPC will tell is already decided by
// the scenario (npcs[].knowledge and its `when`), so a dice check on a plain
// question could only take away an answer the story meant to give.

/** Doing something TO the other person, or pretending: never a plain question. */
const PRESSURE = /騙|骗|謊|谎|哄|逼|套[話话問问出]|質問|质问|拷|審問|审问|盤問|盘问|威脅|威胁|恐嚇|恐吓|勸|劝|說服|说服|假裝|假装|裝作|装作|佯|冒充|謊稱|誘|诱|賄|贿|收買|收买|塞錢|塞钱|試探|试探|暗示|旁敲|假借|藉口|借口/;
/** Asking FOR something is persuasion, not a question. */
const REQUEST = /能不能|可不可以|可否|能否|肯不肯|願不願|愿不愿|願意|愿意|答應|答应|同意|[讓让放帶带給给借][我咱]|交出/;
/** A second action in the same line is judged by the ordinary rules. */
const MORE = /[，,；;。！!]\s*\S|[並并](?!不|非|沒|没)|然後|然后|接著|接着|同時|同时|趁|一邊|一边|順便|顺便/;
const ASK = /^(?:再次?|繼續|继续|直接|當面|当面|小聲|小声|低聲|低声|輕聲|轻声|禮貌地|礼貌地|客氣地|客气地)?(?:(?:向|對|对|跟|和|與|与|同|找)([^，,。；;：:]{1,16}?))?(?:詢問|询问|追問|追问|請教|请教|打聽|打听|打探|閒聊|闲聊|聊|交談|交谈|攀談|攀谈|談談|谈谈|談起|谈起|(提起)|[問问](?![題题卜米神卦鬼靈灵]))(.*)$/;

/** True only when the whole line is one plain question. Anything doubtful says
 *  no, which leaves the action to the ordinary dice rules. */
export function isPlainQuestion(text: string): boolean {
  // Words in quotes are what is said, not what is done.
  const line = text.replace(/「[^」]*」?|『[^』]*』?|“[^”]*”?|"[^"]*"?/g, "").trim().replace(/[。！!？?：:\s]+$/, "");
  const m = ASK.exec(line);
  if (!m) return false;
  const [, who = "", lift, rest] = m;
  // 「向他提起火災」 talks; 「提起箱子」 and 「和他提起箱子」 lift.
  if (lift && !/^(?:再次?)?[向對对]/.test(line)) return false;
  if (PRESSURE.test(who) || MORE.test(rest) || REQUEST.test(text)) return false;
  // 「問他是不是在騙人」 asks about a lie; 「問話騙他說出」 tells one.
  return !/(?:騙|骗|哄|逼|套|威脅|威胁|恐嚇|恐吓|勸|劝|說服|说服|誘|诱)[他她它牠對对出]/.test(rest);
}

const TALK_TAG = /^\s*[\[【]\s*(?:說服|话术|話術|说服|魅惑|恐嚇|恐吓|心理學|心理学)\s*[\]】]\s*/;
/** 「[話術] 向王伯打聽火災」 → 「向王伯打聽火災」. The tag is what makes a button roll. */
export function untagQuestion(choice: string): string {
  const body = choice.replace(TALK_TAG, "");
  return body !== choice && isPlainQuestion(body) ? body : choice;
}
