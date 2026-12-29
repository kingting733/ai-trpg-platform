import { extractStructuredJson } from "@/lib/ai/structured-json";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadDraftScenarioForRoom } from "@/lib/server/room-scenario";
import {
  buildPartyRoster,
  buildLanguageInstruction,
  ROSTER_CONSTRAINT,
  ScenarioGMContext,
  NpcEntry,
  sanitizeChoices,
  CHOICE_COUNT,
} from "@/lib/ai/gm";
import { resolveScenarioObjectives } from "@/lib/game/objectives-def";
import { opensFire } from "@/lib/game/resolution";
import { chatParams, resolveAI } from "@/lib/ai/provider";
import {
  coerceLocationGraph,
  coerceLocationState,
  initLocationState,
  unshownClueObjects,
  describeMissedSights,
  evaluateNpcPlacements,
  applyDiscovers,
  evaluateUnlocks,
  locationShortName,
  prepareLocationTurn,
  resolveNpcPresence,
} from "@/lib/game/locations";

export interface OpeningScene {
  scene: string;
  choices: string[];
}

type PartyMember = {
  name: string; playerName?: string | null; background: string | null;
  dex: number; hp: number; san: number; mp: number;
  str: number; con: number; siz: number; app: number;
  int: number; pow: number; edu: number; luck: number;
};

// 900 was too tight to be safe: it had to cover a 6-8 sentence scene, 3
// choices, JSON syntax — and, on a reasoning model, the hidden thinking too.
const OPENING_MAX_TOKENS = 2400;

// A normal opening takes 5-15 seconds. Without a limit, an AI that never answers
// held the request until Vercel killed it at 60 seconds; the request was then
// sent again, so the host stared at "主持人說故事中" for two minutes. Stop well
// before the 60, so this route can still answer.
const OPENING_TIMEOUT_MS = 40_000;

/** Tolerant parse: models wrap JSON in fences or prose often enough that a bare
 *  JSON.parse of the whole string is the single biggest source of "unusable
 *  response". Finds the outermost object and validates the shape. */
function parseOpening(raw: string): OpeningScene | null {
  try {
    const parsed = extractStructuredJson(raw, "object", v =>
      typeof v.scene === "string" && !!v.scene.trim() && Array.isArray(v.choices)
      && v.choices.filter(c => typeof c === "string" && c.trim()).length >= CHOICE_COUNT);
    const scene = typeof parsed?.scene === "string" ? parsed.scene.trim() : "";
    const choices = Array.isArray(parsed?.choices)
      ? parsed.choices.filter((c: unknown): c is string => typeof c === "string" && c.trim().length > 0).map((c: string) => c.trim())
      : [];
    if (!scene || choices.length < CHOICE_COUNT) return null;
    return { scene, choices };
  } catch (err) {
    console.error("[gm/opening] parseOpening JSON.parse failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** The placeholder shown when generation fails. It used to be English-only,
 *  which in a zh-TW game announced the failure to the players in the wrong
 *  language on the very first screen they ever see. */
function fallbackOpening(
  language: string | null | undefined,
  firstCharName: string,
  scenarioTitle: string
): OpeningScene {
  const isEnglish = (language ?? "").trim().toLowerCase().startsWith("en");
  if (isEnglish) {
    return {
      scene: `The adventure begins. The party stands at the threshold of ${scenarioTitle}.`,
      choices: [
        `${firstCharName} looks around carefully, assessing the surroundings`,
        `${firstCharName} moves forward cautiously, staying alert`,
        `${firstCharName} speaks up, addressing the group`,
      ],
    };
  }
  return {
    scene: `故事就此開始。眾人站在《${scenarioTitle}》的起點，空氣裡有種說不出的緊繃。`,
    choices: ["[偵查] 檢查四周", "[聆聽] 留神細聽", "與同伴商量下一步"],
  };
}

function buildGMContextBlock(ctx: ScenarioGMContext): string {
  const parts: string[] = [];
  if (ctx.openingScene) parts.push(`Opening Scene to narrate:\n${ctx.openingScene}`);
  if (ctx.npcs.length) {
    const npcLines = ctx.npcs.map((n) => {
      return `  - ${n.name} | HP ${n.hp} MP ${n.mp} | STR ${n.str} CON ${n.con} SIZ ${n.siz} DEX ${n.dex} APP ${n.app} INT ${n.int} POW ${n.pow} EDU ${n.edu} LUCK ${n.luck}\n    Personality: ${n.personality}\n    Goal: ${n.goal}`;
    }).join("\n");
    parts.push(`NPCs:\n${npcLines}`);
  }
  if (ctx.objectives.length) parts.push(`Winning Targets — team-wide, any ONE character completing each satisfies it (never name or announce these to players):\n${ctx.objectives.map((o) => `  - ${o.text}`).join("\n")}`);
  if (ctx.failureConditions) parts.push(`Failure Conditions — narrative guidance only (the server does not enforce these; defeat comes from the ending system or the turn limit):\n${ctx.failureConditions}`);
  if (ctx.failureTurnLimit != null) parts.push(`Failure Turn Limit: Game ends in defeat if round ${ctx.failureTurnLimit} finishes without a resolution`);
  if (ctx.endingConditions) parts.push(`Additional Ending Notes:\n${ctx.endingConditions}`);
  if (ctx.gmNotes) parts.push(`Additional GM Notes:\n${ctx.gmNotes}`);
  if (ctx.sourceDocument) {
    parts.push(
      `FULL STORY — ORIGINAL MODULE TEXT (canonical; open the adventure faithfully to it, but reveal only what the opening scene should show):\n${ctx.sourceDocument}`
    );
  }
  if (!parts.length) return "";
  return `\nGM WORLD CONTEXT (never share this with players directly):\n${parts.join("\n\n")}`;
}

async function generateOpening(
  scenarioTitle: string,
  objective: string | null,
  rules: string | null,
  gmContext: ScenarioGMContext | null,
  characters: PartyMember[],
  language?: string | null,
  /** The place the party starts in. Nobody ever "arrives" there, so its
   *  first-visit beat has to be played here or it never happens. */
  start?: { name: string; desc: string; onEnter: string; people: string | null } | null,
): Promise<OpeningScene | null> {
  const ai = await resolveAI("gm");
  const { provider, model, apiKey, baseUrl } = ai;

  const partySize = characters.length;
  const charList = buildPartyRoster(characters);
  const names = characters.map((c) => c.name).join(", ");
  const firstCharName = characters[0]?.name ?? "the party";
  const gmCtxBlock = gmContext ? buildGMContextBlock(gmContext) : "";
  const langBlock = buildLanguageInstruction(language);

  const openingInstruction = gmContext?.openingScene
    ? `Use the "Opening Scene to narrate" above as the basis for your opening narration — expand it into a vivid 6-8 sentence scene, rich in atmosphere and sensory detail, that introduces all party members.`
    : `Write the opening scene. Describe the environment vividly in 6-8 sentences, rich in atmosphere and sensory detail, placing all party members in the world.`;

  const startBlock = start
    ? `\nSTARTING LOCATION (GM-internal instructions — play them, never quote or explain them): ${start.name}${start.desc ? ` — ${start.desc}` : ""}${
        start.onEnter
          ? `\nFIRST-VISIT BEAT — REQUIRED: this happens in THIS opening scene, on screen, before the scene ends. If it contains words somebody says, broadcasts or has written down, the players must hear or read those words exactly: ${start.onEnter}`
          : ""
      }${start.people ? `\n${start.people}` : ""}\n`
    : "";

  const systemPrompt = `You are an AI Game Master starting a multiplayer TRPG adventure called "${scenarioTitle}".
${langBlock}${objective ? `Objective: ${objective}` : ""}
${rules ? `Special Rules: ${rules}` : ""}
${gmCtxBlock}
${startBlock}
${ROSTER_CONSTRAINT}

PARTY ROSTER (${partySize} character${partySize > 1 ? "s" : ""}) — the only valid character names are: ${names}
${charList}

NARRATION RULES:
- This is a MULTIPLAYER game. Narrate in THIRD PERSON as a neutral Game Master.
- NEVER use "you". Refer to each character by their exact roster name, or collectively as "the party"/"the group".
- Introduce all roster characters in the opening scene by name.
- TONE & ATMOSPHERE: Match the mood of the genre and setting, using sensory detail to make the world vivid and immersive.
- INFORMATION GATING: Set the scene and hook the players, but do NOT reveal the plot, clues, secrets, or twists up front — those are uncovered through play.

${openingInstruction} Then suggest exactly ${CHOICE_COUNT} possible first actions in the current room. Write each as the action itself WITHOUT naming any character and WITHOUT "you" (e.g. "檢查大門" / "examine the door", NOT "${firstCharName} examines the door") — the game already knows whose turn it is. Keep each short and action-only.

Respond ONLY with valid JSON in this exact format (no markdown, no extra text):
{"scene":"<opening narration here>","choices":["<action 1>","<action 2>"]}`;

  const userMessage = "Begin the adventure.";

  if (!apiKey) {
    console.error("[opening] AI_API_KEY is not set — serving the placeholder opening scene.");
    return fallbackOpening(language, firstCharName, scenarioTitle);
  }

  // The opening is a GM narration, so it follows the "gm" call site's toggle.
  // WITHOUT this the request omitted the flag entirely — and DeepSeek V4
  // defaults reasoning ON, so the model spent the whole max_tokens budget
  // thinking and returned an empty string. JSON.parse("") then threw straight
  // into the silent catch below, which is why round 1 was ALWAYS the English
  // placeholder rather than occasionally.
  const params = await chatParams(ai, "gm", OPENING_MAX_TOKENS, 0.85);

  try {
    let raw = "";
    if (provider === "anthropic") {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          system: systemPrompt,
          messages: [{ role: "user", content: userMessage }],
          max_tokens: OPENING_MAX_TOKENS,
        }),
        signal: AbortSignal.timeout(OPENING_TIMEOUT_MS),
      });
      const data = await res.json();
      raw = data.content?.[0]?.text?.trim() ?? "";
    } else {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userMessage }],
          ...params,
        }),
        signal: AbortSignal.timeout(OPENING_TIMEOUT_MS),
      });
      const data = await res.json();
      raw = data.choices?.[0]?.message?.content?.trim() ?? "";
      if (!raw) {
        const choice = data.choices?.[0];
        console.error(
          `[opening] HTTP 200 but EMPTY content (model=${model}, provider=${provider}, ` +
          `thinking=${provider !== "deepseek" ? "n/a" : "thinking" in params ? "disabled" : "enabled"}). ` +
          `finish_reason=${choice?.finish_reason} usage=${JSON.stringify(data.usage)} ` +
          `apiError=${JSON.stringify(data.error ?? null)}. ` +
          `reasoning_tokens at or near max_tokens=${OPENING_MAX_TOKENS} means reasoning ate the budget.`
        );
      }
    }

    const parsed = parseOpening(raw);
    if (parsed) return parsed;
    throw new Error(`unusable response (${raw.length} chars): ${JSON.stringify(raw.slice(0, 300))}`);
  } catch (err) {
    // No answer in time: write nothing, so the host can simply try again. A
    // placeholder here would become the permanent first scene of the game.
    if (err instanceof Error && err.name === "TimeoutError") {
      console.error(`[opening] AI did not answer within ${OPENING_TIMEOUT_MS}ms for "${scenarioTitle}" (model=${model}, provider=${provider}) — nothing saved, the host can retry.`);
      return null;
    }
    // NEVER silent: this fallback is the English placeholder players were
    // seeing on round 1 of every game, and the old bare `catch {}` gave no
    // way to tell an API failure from a parse failure.
    console.error(
      `[opening] generation failed for "${scenarioTitle}" (model=${model}, provider=${provider}) — ` +
      `serving the placeholder opening scene. Cause:`,
      err instanceof Error ? err.message : err
    );
    return fallbackOpening(language, firstCharName, scenarioTitle);
  }
}

function canGenerateOpening(room: {
  status: string | null;
  current_round: number | null;
}): boolean {
  return room.status === "in_progress" && (room.current_round ?? 0) <= 1;
}

const SCENARIO_COLUMNS =
  "title, objective, rules, opening_scene, npcs, objectives, winning_targets, each_player_targets, failure_conditions, failure_turn_limit, ending_conditions, gm_notes, source_document, language, location_graph";

export async function POST(request: Request) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let roomId = "";
  try {
    const body = (await request.json()) as { roomId?: string };
    roomId = typeof body?.roomId === "string" ? body.roomId.trim() : "";
  } catch (err) {
    console.error("[gm/opening] failed to parse request body:", err);
    return NextResponse.json({ error: "無效的請求格式。" }, { status: 400 });
  }
  if (!roomId) {
    return NextResponse.json({ error: "缺少房間 ID。" }, { status: 400 });
  }

  const { data: room } = await supabase
    .from("rooms")
    .select(`*, scenarios(${SCENARIO_COLUMNS})`)
    .eq("id", roomId)
    .single();
  if (!room) return NextResponse.json({ error: "Room not found" }, { status: 404 });

  // Caller must be a player in this room before generating or writing anything.
  const { data: rp, error: rpErr } = await supabase
    .from("room_players")
    .select("user_id")
    .eq("room_id", roomId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (rpErr) {
    console.error("[gm/opening] room_players lookup failed:", rpErr);
    return NextResponse.json({ error: "驗證房間成員身分失敗。" }, { status: 500 });
  }
  if (!rp) {
    return NextResponse.json({ error: "你不在此房間中。" }, { status: 403 });
  }
  // A draft room's scenario is hidden from everyone but its creator by RLS.
  if (!(room as any).scenarios) (room as any).scenarios = await loadDraftScenarioForRoom(room, SCENARIO_COLUMNS);

  // Guard 1: opening can only run on an active room at round 0 or 1.
  if (!canGenerateOpening(room)) {
    return NextResponse.json(
      { error: "冒險已在進行中或已結束，無法重設開場。" },
      { status: 409 },
    );
  }

  const admin = createAdminClient();

  // Guard 2: idempotency — if an opening gm_response already exists, return it
  // with zero LLM calls and zero DB writes. If players already took an action,
  // refuse to rewrite the opening.
  const { data: existingLogs, error: existingLogErr } = await admin
    .from("story_logs")
    .select("id, entry_type, content")
    .eq("room_id", roomId)
    .in("entry_type", ["gm_response", "action"])
    .order("created_at", { ascending: true })
    .limit(5);
  if (existingLogErr) {
    console.error("[gm/opening] existing story_logs check failed:", existingLogErr);
    return NextResponse.json({ error: "檢查開場狀態失敗。" }, { status: 500 });
  }
  const existingGm = (existingLogs ?? []).find((l) => l.entry_type === "gm_response");
  if (existingGm) {
    return NextResponse.json({
      scene: existingGm.content,
      choices: Array.isArray(room.current_choices) ? room.current_choices : [],
      choicesForPlayerId: room.current_choices_for_player_id ?? null,
      alreadyGenerated: true,
    });
  }
  if ((existingLogs ?? []).some((l) => l.entry_type === "action")) {
    return NextResponse.json(
      { error: "冒險已在進行中或已結束，無法重設開場。" },
      { status: 409 },
    );
  }

  const { data: characters } = await supabase
    .from("characters")
    .select("*, users(username)")
    .eq("room_id", roomId);

  if (!characters || characters.length === 0) {
    return NextResponse.json(
      { error: "No characters found in this room — cannot generate opening scene." },
      { status: 400 }
    );
  }

  const sortedChars = [...characters].sort((a: any, b: any) => b.dex - a.dex);
  const firstPlayerId = room.current_turn_player_id ?? sortedChars[0]?.user_id ?? null;

  const party: PartyMember[] = sortedChars.map((c: any) => ({
    name: c.name,
    playerName: c.users?.username ?? null,
    background: c.background ?? null,
    dex: c.dex, hp: c.hp, san: c.san, mp: c.mp ?? 0,
    str: c.str, con: c.con, siz: c.siz, app: c.app,
    int: c.int, pow: c.pow, edu: c.edu, luck: c.luck,
  }));

  const scenario = (room as any).scenarios;
  const structuredNpcs: NpcEntry[] = Array.isArray(scenario?.npcs)
    ? scenario.npcs.filter((n: any) => n && typeof n === "object" && typeof n.name === "string" && typeof n.hp === "number") as NpcEntry[]
    : [];
  const gmContext: ScenarioGMContext | null = scenario ? {
    openingScene: scenario.opening_scene ?? null,
    npcs: structuredNpcs,
    objectives: resolveScenarioObjectives(scenario.objectives, scenario.winning_targets, scenario.each_player_targets),
    failureConditions: scenario.failure_conditions ?? null,
    failureTurnLimit: scenario.failure_turn_limit ?? null,
    endingConditions: scenario.ending_conditions ?? null,
    gmNotes: scenario.gm_notes ?? null,
    sourceDocument: scenario.source_document ?? null,
  } : null;

  const locationGraph = coerceLocationGraph((room as any).scenarios?.location_graph);
  // The same node init-turns puts everyone on.
  const openingNode = locationGraph
    ? locationGraph.nodes.find((n) => n.id === initLocationState(locationGraph).current)
    : undefined;

  // The same answer to "who is here" that the first turn will work with.
  let people: string | null = null;
  if (locationGraph && openingNode && locationGraph.npc_placements.length) {
    const roster = structuredNpcs.map((n) => ({ id: n.id, name: n.name }));
    const at = prepareLocationTurn(locationGraph, (room as any).location_state, sortedChars, 1, {}).state;
    const places = roster.map((n) => ({ name: n.name, p: resolveNpcPresence(locationGraph, at, 1, {}, n.id ?? n.name, roster) }));
    const here = places.filter(({ p }) => p.kind === "at" && p.node === openingNode.id).map((n) => n.name);
    const away = places.filter(({ p }) => p.kind === "offstage" || (p.kind === "at" && p.node !== openingNode.id)).map((n) => n.name);
    people = [
      `PEOPLE HERE (system-decided): ${here.length ? here.join("、") : "none of the NPCs"}. If one of them leaves in the text above, end the scene before that happens.`,
      away.length ? `NOT HERE — they may be mentioned, but never appear, speak or act in this scene: ${away.join("、")}.` : "",
    ].filter(Boolean).join("\n");
  }

  const opening = await generateOpening(
    scenario?.title ?? "Unknown Scenario",
    scenario?.objective ?? null,
    scenario?.rules ?? null,
    gmContext,
    party,
    scenario?.language ?? null,
    openingNode
      ? { name: locationShortName(openingNode.name), desc: openingNode.desc, onEnter: openingNode.on_enter, people }
      : null,
  );
  if (!opening) {
    return NextResponse.json({ error: "主持人暫時沒有回應，請再試一次。" }, { status: 503 });
  }

  // Location state is now seeded deterministically by /init-turns. Never
  // overwrite an existing non-null location_state; only build a fallback in
  // memory if room.location_state is still null (legacy/direct calls).
  const existingLocState =
    locationGraph && room.location_state != null
      ? coerceLocationState(room.location_state, locationGraph)
      : null;

  let seededLocationState: ReturnType<typeof initLocationState> | null = null;
  let startNode: NonNullable<typeof locationGraph>["nodes"][number] | undefined;
  let unlockedNames: string[] = [];
  if (locationGraph && room.location_state == null) {
    seededLocationState = initLocationState(locationGraph);
    if (seededLocationState.current) {
      for (const c of sortedChars) seededLocationState.positions[c.id] = seededLocationState.current;
      startNode = locationGraph.nodes.find((n) => n.id === seededLocationState!.current);
      applyDiscovers(locationGraph, seededLocationState, seededLocationState.current);
      const unlocks = evaluateUnlocks(locationGraph, seededLocationState, 1, {});
      unlockedNames = unlocks.unlocked.map((n) => locationShortName(n.name));
    }
  }

  const effectiveLocState = existingLocState ?? seededLocationState;
  // Whatever stands in plain sight at the starting place must be in the text,
  // whether or not the AI wrote it (see describeMissedSights). The shown marks
  // are not saved here — this route never overwrites location_state — so the
  // first turn reads them back from the opening text.
  if (locationGraph && effectiveLocState?.current) {
    const roster = structuredNpcs.map((n) => ({ id: n.id, name: n.name }));
    const missed = describeMissedSights(
      locationGraph, effectiveLocState, effectiveLocState.current, 1, opening.scene, roster,
      evaluateNpcPlacements(locationGraph, effectiveLocState, 1, {}, effectiveLocState.current, roster),
    );
    if (missed) {
      console.info(`[sights] opening room=${roomId} GM left out visible objects; added: ${missed}`);
      opening.scene = `${opening.scene.trimEnd()}\n\n${missed}`;
    }
  }
  const sanitizedChoices = sanitizeChoices(
    // Nobody starts with a gun, and the server refuses a shot without one.
    opening.choices.filter((c) => typeof c === "string" && !opensFire(c) && !/[\[【]射擊[\]】]/.test(c)),
    party.map((p) => p.name),
    locationGraph,
    effectiveLocState,
    effectiveLocState?.current ?? null,
    // Never offer an object the opening did not show.
    locationGraph && effectiveLocState
      ? unshownClueObjects(locationGraph, effectiveLocState, effectiveLocState.current, opening.scene)
      : undefined,
  );

  // Guard 3: atomic claim on opening publication — only one concurrent request
  // may transition current_choices_for_player_id from NULL while the room is
  // still in_progress at round <= 1.
  const { data: claimedRoom, error: roomUpdateErr } = await admin
    .from("rooms")
    .update({
      current_choices: sanitizedChoices,
      current_choices_for_player_id: firstPlayerId,
    })
    .eq("id", roomId)
    .eq("status", "in_progress")
    .lte("current_round", 1)
    .is("current_choices_for_player_id", null)
    .select("id")
    .maybeSingle();

  if (roomUpdateErr) {
    console.error("[gm/opening] failed to claim opening on room:", roomUpdateErr);
    return NextResponse.json({ error: "更新房間開場狀態失敗。" }, { status: 500 });
  }

  if (!claimedRoom) {
    // Lost the race (or room moved past round 1). Return the winner's opening if
    // it has already landed, without inserting a duplicate gm_response.
    const { data: winnerGm } = await admin
      .from("story_logs")
      .select("content")
      .eq("room_id", roomId)
      .eq("entry_type", "gm_response")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (winnerGm) {
      const { data: freshRoom } = await admin
        .from("rooms")
        .select("current_choices, current_choices_for_player_id")
        .eq("id", roomId)
        .maybeSingle();
      return NextResponse.json({
        scene: winnerGm.content,
        choices: Array.isArray(freshRoom?.current_choices) ? freshRoom.current_choices : [],
        choicesForPlayerId: freshRoom?.current_choices_for_player_id ?? null,
        alreadyGenerated: true,
      });
    }
    return NextResponse.json(
      { error: "冒險已在進行中或已結束，無法重設開場。" },
      { status: 409 },
    );
  }

  const { error: openingLogErr } = await admin.from("story_logs").insert({
    room_id: roomId,
    round_number: 1,
    entry_type: "gm_response",
    content: opening.scene,
  });
  if (openingLogErr) {
    console.error("[gm/opening] failed to insert gm_response story_log; releasing claim:", openingLogErr);
    const { error: rollbackErr } = await admin
      .from("rooms")
      .update({ current_choices: [], current_choices_for_player_id: null })
      .eq("id", roomId);
    if (rollbackErr) {
      console.error("[gm/opening] failed to release opening claim:", rollbackErr);
    }
    return NextResponse.json({ error: "寫入開場劇情失敗。" }, { status: 500 });
  }

  // Fallback-only location_state backfill: guarded by `.is("location_state", null)`
  // in Postgres so a populated location_state can never be overwritten.
  if (seededLocationState) {
    const { data: seededRow, error: locErr } = await admin
      .from("rooms")
      .update({ location_state: seededLocationState })
      .eq("id", roomId)
      .is("location_state", null)
      .select("id")
      .maybeSingle();
    if (locErr) {
      console.error("[gm/opening] failed to backfill location_state:", locErr);
    } else if (seededRow && seededLocationState.current && startNode) {
      const startImage = startNode.node_image?.trim();
      const startText = startNode.node_text?.trim();
      if (startImage || startText) {
        const { error: mediaLogErr } = await admin.from("story_logs").insert({
          room_id: roomId,
          round_number: 1,
          entry_type: "location_media",
          content:
            startText && startText.length > 0
              ? startText
              : `📍 你身處「${locationShortName(startNode.name)}」。`,
          media_url: startImage || null,
        });
        if (mediaLogErr) {
          console.error("[gm/opening] failed to insert location_media story_log:", mediaLogErr);
        }
      }
      if (unlockedNames.length > 0) {
        const { error: unlockLogErr } = await admin.from("story_logs").insert({
          room_id: roomId,
          round_number: 1,
          entry_type: "system",
          content: `🗺 新地點解鎖：${unlockedNames.join("、")}`,
        });
        if (unlockLogErr) {
          console.error("[gm/opening] failed to insert unlock story_log:", unlockLogErr);
        }
      }
    }
  }

  return NextResponse.json({
    scene: opening.scene,
    choices: sanitizedChoices,
    choicesForPlayerId: firstPlayerId,
  });
}
