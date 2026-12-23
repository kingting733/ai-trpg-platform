// Server-authoritative NPC aggression — the mirror of the player attack path.
//
// When an NPC is hostile and present in the scene, the SERVER rolls its attack
// against a player using the same resolveAttack machinery players use (to-hit,
// the target's 閃避, damage + STR/SIZ bonus, crit, fumble). The AI GM only
// narrates the outcome the system computed. This keeps NPC combat fair,
// dodge-able, and consistent instead of left to the GM's whim.

import {
  resolveActionTarget, type CheckCharacter, type AttackType, type RollResult,
  type TargetIdentity, type TargetKey, type TargetResult, type InjurySeverity,
} from "./resolution";

export type NpcDisposition = "hostile" | "neutral" | "friendly";

/** Does a hostile NPC come after an investigator who leaves the place it is in?
 *  "none" (default) stays put; "once" follows to ONE further place and then
 *  gives up; "always" keeps following. See startChases in lib/game/locations. */
export type NpcChase = "none" | "once" | "always";

export function coerceChase(v: unknown): NpcChase {
  return v === "once" || v === "always" ? v : "none";
}

/** Combat-relevant runtime state, stored per NPC in rooms.npc_states. */
export interface NpcRuntimeState {
  hp: number;
  max_hp: number;
  alive: boolean;
  /** Runtime combat stance — OVERRIDES the scenario disposition. Set to
   *  "hostile" on retaliation, "neutral" when pacified. */
  stance?: NpcDisposition;
  /** Legacy one-way hostility flag (pre-stance rooms). Read for back-compat. */
  hostile?: boolean;
  /** Round of this NPC's most recent attack — throttles to one per round. */
  last_attack_round?: number;
  /** Place-node id where an unplaced hostile NPC is anchored on a map. */
  at_node?: string;
}

/** Does this NPC turn on whoever attacks it? The editor promises
 *  「友善（從不攻擊）」: a friendly NPC never attacks — not even after being
 *  hurt; it cowers, flees or pleads instead. Everyone else fights back. */
export function fightsBack(disposition: NpcDisposition): boolean {
  return disposition !== "friendly";
}

/** Effective stance = runtime override, else the legacy hostile flag, else the
 *  scenario disposition. Lets pacify work even on disposition:"hostile" NPCs.
 *  A friendly NPC is never hostile, whatever its state says: rooms saved
 *  before fightsBack() existed can carry a stance "hostile" from an old
 *  retaliation, and it must not make a 「從不攻擊」 NPC attack. */
export function effectiveStance(
  state: NpcRuntimeState | undefined | null,
  disposition: NpcDisposition,
): NpcDisposition {
  if (!fightsBack(disposition)) return disposition;
  if (state?.stance) return state.stance;
  if (state?.hostile) return "hostile";
  return disposition;
}

export function isNpcHostile(
  state: NpcRuntimeState | undefined | null,
  disposition: NpcDisposition,
): boolean {
  return effectiveStance(state, disposition) === "hostile";
}

/** Stats needed to make an NPC attack; sourced from the scenario NpcEntry. */
export interface NpcCombatProfile {
  str?: number;
  siz?: number;
  dex?: number;
  skills?: Record<string, number> | null;
  armed?: boolean;
}

// Average-human fallback so a stat-less, GM-invented NPC can still fight.
const DEF_STR = 50;
const DEF_SIZ = 50;
const DEF_DEX = 50;

export function coerceDisposition(v: unknown): NpcDisposition {
  return v === "hostile" || v === "friendly" ? v : "neutral";
}

// A competent-combatant baseline so NPCs aren't stuck at the untrained-player
// 搏鬥/射擊 default of 25. Overridden by any skills the NPC actually carries.
const NPC_BASE_SKILLS = { fighting: 45, firearms: 35 };

/** Shape an NPC into the CheckCharacter that resolveAttack expects. Only the
 *  combat-relevant fields matter; the rest are filled with neutral averages. */
export function npcAsAttacker(profile: NpcCombatProfile): CheckCharacter {
  return {
    hp: 0, san: 0, mp: 0,
    str: profile.str ?? DEF_STR,
    con: 50,
    siz: profile.siz ?? DEF_SIZ,
    dex: profile.dex ?? DEF_DEX,
    app: 50, int: 50, pow: 50, edu: 50, luck: 50,
    skills: { ...NPC_BASE_SKILLS, ...(profile.skills ?? {}) },
  };
}

export function npcAttackType(profile: NpcCombatProfile): AttackType {
  return profile.armed ? "ranged" : "fighting";
}

export interface SocialAddress {
  result: TargetResult;
  deescalation: boolean;
}

const socialVerb = /(?:試圖|試著)?(?:說服|勸說|勸服|勸|安撫|安慰|魅惑|恐嚇|威脅|要求|拜託|懇求|請求|喝令|命令|詢問|質問|觀察|問|persuade\b|charm\b|intimidate\b)/i;
const peaceDemand = /^(?:請|願意|立即|馬上|快|先)?\s*(?:(?:不要再|別再)(?:打了?|攻擊|動手)|放下(?:手中(?:的)?)?武器|投降|住手|停手|停戰|停止攻擊|冷靜(?:下來)?|和解|罷手|停止戰鬥|surrender|stand down|stop fighting)(?:吧|了|啊)?[！!。.\s]*$/i;

/** Resolve who is addressed before consulting hostility or immunity. Only the addressed demand can end combat. */
export function resolveSocialAddressee(text: string, known: readonly TargetIdentity[]): SocialAddress {
  const unresolved: SocialAddress = { result: { kind: "decline" }, deescalation: false };
  // Quoted words may supply the content of a direct demand, never its speaker or addressee.
  const quoted: string[] = [];
  const masked = text.replace(/「([^」]*)(?:」|$)|“([^”]*)(?:”|$)|"([^"]*)(?:"|$)|『([^』]*)(?:』|$)/g,
    (_, a, b, c, d) => { quoted.push(a ?? b ?? c ?? d); return "~" + (quoted.length - 1) + "~"; });
  let address: SocialAddress | undefined;
  for (const clause of masked.split(/[，,。；;\n]/)) {
    const part = clause.trim();
    if (/[？?]|(?:不要|不想|不會|阻止|假裝|如果|別)(?:再)?(?:說服|勸|安撫|恐嚇|威脅|要求)/.test(part)) continue;
    const lead = part.match(/(?:對|向|跟)(?:著)?\s*(.+?)\s*(?:說|喊|吼|講|要求|懇求|表示|問|施壓)(.*)$/);
    const verb = socialVerb.exec(part);
    const before = lead ? part.slice(0, lead.index) : verb ? part.slice(0, verb.index) : "";
    if (/(?:不|別|沒|若|假如|叫|阻止|聽說|他說|她說)/.test(before)) continue;
    if (known.some(t => [t.name, ...(t.aliases ?? [])].some(n => n && before.trimEnd().endsWith(n)))) continue;
    const body = lead ? lead[1] : verb ? part.slice(verb.index + verb[0].length).trim() : part;
    const request = lead ? lead[2] : "";
    // Separate the first complement and keep its entire demand (including negation).
    const split = body.match(/^(.+?)(?:\s+to\s+|(?:要他|讓他|請他|要她|讓她|請她|讓其)|(?=放下|投降|住手|停手|停戰|停止|冷靜|和解|罷手|別|不|交出|告訴|透露|交代|幫忙|帶路|讓路|開門|離開|讓我|給我|是否|為何|是誰|的動作|的表情|關於|談起|提到|[：:~]))(.*)$/i);
    const object = (split ? split[1] : body).trim();
    const words = (request || split?.[2] || "").replace(/~(\d+)~/g, (_, i) => quoted[Number(i)]).replace(/^[：:\s]+/, "").trim();
    if (!lead && !verb && !known.some(t => [t.name, ...(t.aliases ?? [])].includes(object))) continue;
    if (!object) continue;
    const indirect = /^(?:他|她|牠|它|對方|敵人|那個人|him|her|it)$/i.test(object);
    // A pronoun cannot silently bypass another possible addressee (including a teammate).
    const possible = new Set(known.filter(t => t.eligible).map(t => t.key));
    const result: TargetResult = indirect && possible.size !== 1 ? { kind: "ambiguous" }
      : resolveActionTarget({ object, explicitAim: !indirect }, known, indirect ? "spell" : "none");
    if (address) return { result: { kind: "ambiguous" }, deescalation: false };
    address = { result, deescalation: peaceDemand.test(words) };
  }
  return address ?? unresolved;
}

const influenceSkills = ["說服", "魅惑", "話術", "恐嚇", "persuade", "charm", "fast_talk", "intimidate"];
export function applyInfluenceImmunity(rawRoll: RollResult, addressedNpc?: TargetIdentity | null): RollResult {
  if (!rawRoll.requires_check || !addressedNpc?.eligible || !addressedNpc.key.startsWith("NPC:")
    || !addressedNpc.social_immune || !influenceSkills.includes(rawRoll.stat_used ?? "")) return rawRoll;
  return { ...rawRoll, hp_change: 0, san_change: 0, outcome: "failure", consequence_summary: "對方不為所動。" };
}

export function canCalm(finalRoll: RollResult, address: SocialAddress): boolean {
  if (!address.deescalation || !("target" in address.result) || address.result.kind === "decline") return false;
  const npc = address.result.target;
  if (!npc.eligible || !npc.key.startsWith("NPC:") || !npc.hostile || npc.social_immune || !finalRoll.requires_check) return false;
  if (finalRoll.outcome !== "success" && finalRoll.outcome !== "critical_success") return false;
  const skill = finalRoll.stat_used ?? "";
  return ["說服", "魅惑", "persuade", "charm"].includes(skill)
    || (finalRoll.outcome === "critical_success" && ["恐嚇", "intimidate"].includes(skill));
}

function exactProposalTarget(ref: string, known: readonly TargetIdentity[], npc: boolean): TargetIdentity | undefined {
  const name = ref.trim().toLowerCase();
  if (/^(?:無|none|null)?$/i.test(name)) return undefined;
  const matches = known.filter(t => t.key.startsWith(npc ? "NPC:" : "PC:")
    && (ref === t.key || [t.name, ...(t.aliases ?? [])].some(n => n.trim().toLowerCase() === name)));
  return new Set(matches.map(t => t.key)).size === 1 ? matches[0] : undefined;
}

/** Confirmation only. Never award peace or emit a second stance/log event from this result. */
export function corroboratesCalm(
  proposal: string | string[] | null | undefined, authorized: TargetKey | null, known: readonly TargetIdentity[],
): boolean {
  if (!authorized || !proposal) return false;
  return (Array.isArray(proposal) ? proposal : [proposal]).some(name => {
    const target = exactProposalTarget(name, known, true);
    return target?.eligible && target.key === authorized;
  });
}

export interface InjuryPermit {
  kind: "hazard";
  node: string;
  target: TargetKey;
  maxSeverity: InjurySeverity;
  used: boolean;
}
interface ProposedInjury { target: string; is_npc: boolean; severity: InjurySeverity }
const injuryScale: InjurySeverity[] = ["minor", "moderate", "serious", "severe"];

/** Pure transition. Carry the returned spent permit forward before rolling/applying damage. */
export function validateInjuryProposal(
  proposal: ProposedInjury | null | undefined, permit: InjuryPermit | null, currentNode: string | null,
  known: readonly TargetIdentity[], settled: ReadonlySet<TargetKey>,
): { target: TargetKey; severity: InjurySeverity; permit: InjuryPermit } | null {
  if (!proposal || !permit || permit.used || permit.kind !== "hazard" || permit.node !== currentNode
    || settled.has(permit.target) || typeof proposal.is_npc !== "boolean") return null;
  const target = exactProposalTarget(proposal.target, known, proposal.is_npc);
  if (!target?.eligible || target.key !== permit.target) return null;
  const severity = Math.min(injuryScale.indexOf(proposal.severity), injuryScale.indexOf(permit.maxSeverity));
  return severity < 0 ? null : { target: target.key, severity: injuryScale[severity], permit: { ...permit, used: true } };
}
