# 06 — Lessons log (append-only; format defined in 04-maintenance-protocol.md)

### 2026-07-03 — AI judge returned empty because of token starvation, not logic
- Context: objective tracker "seldom works" despite correct prompt/wiring.
- Symptom: `[objectives:check] no verdict — callAI returned empty` on HTTP 200.
- Root cause: judge call had `max_tokens: 200`; the classify model spends hidden reasoning tokens from that budget before emitting JSON → empty visible output.
- Fix: budget 800 (`AI_CLASSIFY_MAX_TOKENS`), plus logging of finish_reason/usage on empty-200s.
- Rule: an empty LLM response on HTTP 200 is a budget/model problem, not a prompt problem — log finish_reason before touching prompts.
- File updated: 00-diagnosis (P1).

### 2026-07-03 — Two AI prompts in one pipeline contradicted each other
- Context: objectives never completed even on exact-text input.
- Symptom: judge demanded "GM narration explicitly confirms success" while the GM was ordered to never announce objectives.
- Root cause: two prompts written at different times, never read side by side.
- Fix: judge now scores concrete narrated events, told the GM won't announce.
- Rule: when two prompts hand off to each other, read both together and check what one requires the other is allowed to produce.
- File updated: lessons only.

### 2026-07-03 — Keyword lists silently missing the most obvious word
- Context: "attack NPC" did nothing; passed STR check, no damage, no dodge log.
- Symptom: combat path skipped entirely; degraded to a solo check.
- Root cause: `detectAttackType` keyword list lacked the literal word "attack" (and kill/shoot/踢/殺…).
- Fix: expanded lists; ranged verbs split into their own class.
- Rule: when a detector "never fires", test its trigger list against the user's exact input before debugging downstream.
- File updated: lessons only.

### 2026-07-03 — One-way state flags create permanent wrong behavior
- Context: NPC kept attacking after the story made peace.
- Symptom: hostility set on retaliation, no code path ever cleared it.
- Root cause: boolean `hostile` designed for onset only; no de-escalation authority.
- Fix: runtime `stance` overriding disposition + two validated clear paths (passed social check; GM `npc_calmed` field).
- Rule: any flag set by an event needs an explicit answer to "what clears it?" at design time — "nothing" must be a deliberate choice.
- File updated: 02-rubric §9 pattern.

### 2026-07-03 — Renamed enum values left stale comparisons elsewhere
- Context: winning gave "失敗結局不開放角色成長".
- Symptom: growth gate checked `ending_type === "good"|"normal"` while the ending system now writes `"victory"`; UI masked it by falling back to a default badge.
- Root cause: the ending-type enum was renamed without grepping for consumers of the old literal values.
- Fix: shared `endingAllowsGrowth()` helper as single source of truth.
- Rule: when renaming stored enum values, grep the whole repo for every literal of the OLD values before shipping.
- File updated: lessons only.

### 2026-07-03 — Fuzzy matching needs both looseness AND ambiguity guards
- Context: travel/attack targeting: "去" false-teleports vs "go 門口" not matching "1404 室門口".
- Symptom: oscillating between too-strict (players can't move) and too-loose (teleport on unrelated text).
- Root cause: matching tuned as one knob; it's two — trigger sensitivity and target resolution.
- Fix: permissive triggers + strict resolution (unlocked-only, partial matches allowed but declined when two candidates are close) + GM `move_to` fallback validated by server.
- Rule: make triggers generous and resolution conservative; on ambiguity decline rather than guess; give the AI a validated escape hatch for natural language.
- File updated: 00-diagnosis (P2).

### 2026-07-03 — "Award if exactly one remains" style special cases surprise everyone
- Context: searching a room with 2 clues awarded nothing; with 1 clue it worked.
- Symptom: intermittent-looking evidence awards.
- Root cause: generic-search fallback only fired at `unfound.length === 1`.
- Fix: method-matching (search-type 取得方式 vs specific actions like 破壞電腦).
- Rule: count-dependent special cases (`length === 1`) in game logic are bug factories — prefer classifying intent.
- File updated: lessons only.

### 2026-07-03 — Player-visible surfaces leaked GM-internal info in three places
- Context: 證物 highlighted gold in bag, `🔎 取得證物` log line, `已取得證物 N 件` count in the location panel.
- Symptom: players could identify plot-critical items and clue counts.
- Root cause: each new UI surface rendered raw internal state; no shared "player-safe rendering" rule existed, so the same leak was re-created independently three times.
- Fix: uniform 📦 物品 wording everywhere; count removed.
- Rule: any new player-facing render of game state must be checked against "does this reveal importance/progress the GM hides?" — the same leak reappears on every new surface.
- File updated: CLAUDE.md non-negotiables.

### 2026-07-12 — GM prompt audit: rules drift into contradiction; enforce in code
- Context: full review of the GM narration prompt stack (buildSystemPrompt / buildTurnMessage / criticalGuidance).
- Symptoms found: (1) line ordering choices "in third person for <Name>" directly contradicted the later NO CHARACTER NAME rule — a fossil from before the no-name change; (2) the turn-message epilogue said "6-8 sentences, rich in atmosphere" while WRITING STYLE demands economical prose — the last-read instruction re-injected the banned purple style every turn; (3) social/occult crit guidance ("恐嚇 crit → 主動洩露資訊") was unscoped and could bulldoze NPC knowledge gates; (4) suggested choices were the only GM output with zero server validation.
- Root cause: the prompt grew by accretion — every fixed bug added a block, and duplicated rules (choice spec stated in both system and turn message) drifted apart independently.
- Fix: contradictions deleted, epilogue defers to the style blocks, crit reveals scoped to the NPC KNOWLEDGE list / module text, freelance stuck-hints subordinated to the server PACING NUDGE, and sanitizeChoices() now enforces name-strip / length-clamp / no-locked-or-hidden-location rules in code (anticipating move_to).
- Rules: (a) never state the same rule in two prompt places — one canonical block, referenced elsewhere; (b) when a prompt rule is checkable server-side, enforce it in code and keep the prompt line as guidance only; (c) any crit/bonus guidance that says "reveal information" must name WHICH gate bounds it.
- Files updated: lessons only.

### 2026-09-16 — Objective tracker audit: per-player scope deadlocked rooms; stateless judge needed one memory slot
- Context: full review of the 任務目標 pipeline (definitions → per-turn judge → progress → endings → player UI).
- Symptoms found: (1) `each_player` objectives could never complete once a player who had not done it could no longer act — turn order skipped SAN≤0 characters but the "who still needs to do it" set only excluded HP≤0, and `done` was only recomputed when someone newly completed, so a death after a partial completion also stalled it; (2) multi-step goals ("在四個角落各放一撮米") never completed because the judge saw one turn at a time with no memory of earlier steps; (3) `✓ 目標達成：<objective text>` was written as a player-visible system log — a direct leak of GM-internal wording; (4) `checkFailureTriggered` + two ending-narration helpers were dead exports nobody called, while the opening prompt still told the GM failure conditions "end the adventure in defeat".
- Fix: scope removed entirely (every objective is team-wide; legacy each-player lines migrate as ordinary objectives); judge gains a per-objective cumulative `note` it reads back next turn (memory only — never completes anything by itself; cleared on completion; shown to the GM as 進度, never to players); chat line deleted; dead code deleted; canonical OBJECTIVE RULE lives once in `lib/ai/gm.ts` and the per-turn tracker references it.
- Rules: (a) any "every member must" condition needs an answer for members who become unable to act — if there is none, the condition must not exist; (b) a stateless per-turn classifier cannot judge cumulative goals; give it exactly one explicit, server-validated memory field rather than widening its context window; (c) before wiring a "judge" prompt, grep for callers — a prompt that exists but is never called still misleads whoever reads the editor hint next to it.
- Files updated: lessons only.

### 2026-09-16 — Worked example in a prompt used a field name the coercer never read
- Context: building the story machine's validator on top of the import path.
- Symptom: the creator prompt's EXAMPLE wrote endings with `"summary"`, but `coerceEndings` only read `description` → every ending imported from a prompt-following LLM had an empty epilogue directive, silently.
- Fix: `coerceEndings` accepts `summary` as a synonym (same pattern as NPC knowledge `content`→`info`); example switched to `description`.
- Rule: a worked example inside a prompt is a contract — validate it through the real coercer (the story machine's fixture test now does this for the whole shape) instead of trusting it by eye.
- Files updated: lessons only.

### 2026-09-18 — A trigger keyed on auth.uid() blocks the service role, i.e. exactly the trusted caller
- Context: admin clicked 核准 in /admin and got the publish-gate error meant for creators.
- Symptom: `/api/admin/scenarios/[id]/review` passed its own admin check, then the UPDATE (done with `createAdminClient()`, per the hardening rule) was refused by `enforce_scenario_publish_gate()`.
- Root cause: under the service role there is no user JWT → `auth.uid()` is NULL → `is_admin()` is false. The gate had no notion of "trusted server write", so the one path designed to publish was the one it blocked. Two rules written in different weeks (hardening: sensitive writes use service role; review: only admins may publish) were each correct and jointly impossible.
- Fix: `fix_publish_gate_service_role.sql` — gate also passes when the request's JWT role is `service_role` (`is_service_role()`); the browser can never present that role, so the creator-side guarantee is intact.
- Rule: any DB-side authorization check (`is_admin()`, `auth.uid() = …`) that a service-role route will hit needs an explicit service-role allowance, or the route needs a user-client write plus an RLS policy. Decide which at design time; test the admin path with the admin's real client, not just the creator path.
- Files updated: lessons only.

### 2026-09-18 — "Sole candidate" fallback redirected a named spell onto a bystander
- Context: player picked 萎縮術 and typed the target 「郭一山」; the spell burned 林秀瑤.
- Symptom: explicit target ignored; the only NPC present took the hit and retaliated.
- Root cause: target chain was exact → fuzzy → "if exactly one candidate present, use them". 郭一山 was not a valid target in that scene (elsewhere / not an NPC), fuzzy scored 0, and the fallback — written for 「攻擊她」 — fired on a turn that clearly named someone else. Same chain in the attack path.
- Fix: `findNamedNonCandidate()` — if the text names any known character who is not a candidate, decline with that name in the error; `isBareNameLike()` — a bare name that matched nobody is a miss, not a wildcard. Both fallbacks guarded.
- Rule: a "pick the only option" fallback must first prove the input is UNNAMED. Any known name in the text that is not among the options means the player asked for something you cannot do — say which, do not substitute.
- Files updated: lessons only.

### 2026-09-18 — "He is standing right there" — narration placed an NPC where the placement table did not
- Context: follow-up to the 萎縮術 mis-target. The player insisted 郭一山 was in the same place; the narration had him holding the door as the party stepped into the corridor.
- Symptom: an NPC the story shows beside you is refused (or, before the guard, silently swapped) as a target.
- Root cause: presence is decided by `npc_placements` (last satisfied placement's node); an NPC with any placement is present ONLY there. The GM narrated him at the room's door during the move turn, which reads as "with us" once the party is in the corridor. Server and narration disagreed and the player only saw the narration.
- Fix: the refusal now says where the server has the NPC (「郭一山此刻在『辦公室』，不在你所在的『走廊』」, hidden nodes never named) and `[target:resolve]` logs actor node, named NPC, placement, candidates. `npcPlacementNode()` added for "where is this NPC".
- Rule: when server state refuses something the narration made look possible, the refusal must state the server's fact in the player's terms; otherwise every such refusal is reported as a bug. Creators who want an escort NPC must give him a placement per node (or none, to follow the party).
- Files updated: lessons only.

### 2026-09-16 — Story machine: the writer echoed full_story, so output size scaled with input and got truncated
- Context: first run of the story machine UI on a 68k-character campaign module.
- Symptom: `claude -p --model opus` ran 24 minutes, then the round died with "找不到合法的 JSON" — the raw output stopped mid-sentence inside `full_story`.
- Root cause: writer rule 6 demanded `full_story` verbatim, so a 68k-character input required a 68k-character output on top of the scenario structure; that crossed the model's per-response output limit. The platform's own cap (`SOURCE_DOC_MAX_CHARS`, 100k) never got a chance to apply.
- Fix: the writer now emits the placeholder `__FULL_STORY__` and the machine injects the text after extraction (`injectStory`; CLI `extract --story <file>`); critic/fix prompts get the placeholder too (`stripStory`). Stories over a threshold are condensed first (`condensePrompt`), default sonnet.
- Rule: never ask a model to reproduce input verbatim inside its output — copy it in code; the model's output budget must be spent only on what it has to decide.
- File updated: lessons only (story-machine README documents the contract).

### 2026-09-16 — Validator warned on 或 inside parentheses, the exact form its own message recommends
- Context: five consecutive story-machine runs, two different writer models, each ended with the same warning on the "bad ending" objective.
- Symptom: `目標 …（使用炸藥或鐵鎚） 含有「或」——…例如「取得農場控制權（合作或武力）」` — the recommended example itself contains 或 in parentheses.
- Root cause: the check ran the regex over the whole objective text; the rule's intent is "branches go in parentheses", so parenthesised 或 is compliance, not violation.
- Fix: strip `（…）`/`(…)` before testing (`validate.ts`); verified against the four real strings (three parenthesised pass, the bare "A，或 B" still warns).
- Rule: when a validator message shows a "correct" example, feed that example through the validator — a rule that flags its own example is self-contradictory and models will keep tripping it.
- File updated: lessons only.

### 2026-09-16 — Story machine server died on EPIPE when a role command exited without reading stdin
- Context: zero-token pipeline test with `head -c 3000` standing in for the condenser.
- Symptom: `/api/run` returned a run id, then every request got "Connection refused" — the whole Node process was gone.
- Root cause: `child.stdin.write(prompt)` on a child that had already exited raised an `error` event on the stdin stream with no listener; Node treats an unhandled stream error as fatal.
- Fix: `child.stdin.on("error", () => {})` in `runCmd`; the `close` handler already reports the real outcome.
- Rule: any spawned child that receives piped input needs a stdin error handler — the failing command should fail the step, never the server.
- File updated: lessons only.

### 2026-09-16 — "Most locations unlocked" means many start points; evidence text was narrating conclusions
- Context: reviewing the story machine's output on a campaign-scale module with the product owner.
- Symptom: 10 of 17 locations `unlocked` in free travel mode — the party can jump anywhere on turn 1, so the opening location is meaningless; and `reveal_text` on evidence stated interpretations and scripted NPC reactions ("駕駛技術不錯", "若讓他看清內容物他會改口") instead of what the players perceive.
- Root cause: the creator prompt's guidance said "大部分地點用 unlocked", and nothing distinguished observation from conclusion for evidence text. The engine starts the party on the FIRST unlocked node (`locations.ts`), so extra unlocked nodes are extra starts.
- Fix: one-start rule and observe-don't-conclude rule added to the writer preamble, critic rubric (rules 8, 9), the shared creator guidance in `lib/ai/scenario-json-prompt.ts`, and the machine validator (extra starts → blocking; concluding text → keyword warning).
- Rule: any "initially open" flag is a start point in disguise — count them; and any text the player receives verbatim must be sensory, with meaning kept on the GM side.
- File updated: lessons only (story-machine README documents both rules).

### 2026-09-18 — NPC encounters fired "regardless of location" the turn an item was taken
- Context: product owner reviewing a generated scenario's NPC 觸發事件.
- Symptom: pick up the journal in the sea cave → the mayor "arrives" in the cave next turn. The GM directive literally said "arrives regardless of location, weave in immediately".
- Root cause: `NpcEncounter` had only `when` + `beat`; `evaluateEncounters` fired the turn the condition held, and the condition grammar has no "party is currently at X" term, so authors could not express "when they next come to the town hall".
- Fix: optional `at` (node or container id — wait until the party is there) and `delay` (rounds after the condition first holds) on encounters; `encounters_armed` in LocationState remembers the arming round; GM wording changes when `at` is set. Legacy data unchanged. Author docs, story-machine writer rule 10 / rubric 10 / validator warning added. Verified with a scratch tsx script (legacy, at node, at container, delay, coercion round-trip).
- Rule: any "fires when condition X" trigger needs an answer to WHERE and WHEN it may fire — a trigger with no place gate is a teleport.
- File updated: lessons only.

### 2026-09-28 — CSS 3D: one flattening element anywhere between camera and object squashes it
- Context: draw animation dice moved to a downward-looking camera so the TOP face is the rolled number.
- Symptom: math verified numerically, but landed dice rendered as squashed flat tiles; idle dice looked fine. Then, after fixing that, the reduced-motion dice were flat too.
- Root cause: every element between the perspective root and the cube must keep `transform-style: preserve-3d`, and none may have a grouping property. (1) The toss wrapper animated `opacity` — Chrome flattens that element to a 2D image, which is harmless when it faces the viewer (the old head-on camera hid the bug for weeks) but gets foreshortened inside a tilted camera. (2) In reduced motion the wrapper had no class at all, so it lost `preserve-3d`.
- Fix: fade moved to a wrapper OUTSIDE the camera (which also owns `perspective`); toss keyframes are transform-only; an unconditional `gacha-die-body` class keeps `preserve-3d` regardless of motion mode.
- Rule: numeric checks of the transform chain don't cover rendering — also measure in the browser (face bounding boxes: the result face must be the largest; the outline must be cube-shaped). Never put opacity/filter/clip/overflow on anything inside a 3D chain; keep 3D-structural styles on classes that are always present.
- Files updated: lessons only.

### 2026-09-28 — Horror text effects vanished: an opt-in AI feature decayed under later prompt layers
- Context: owner asked long ago for special text effects on horrifying descriptions; reports never seeing them in play now.
- Symptom: renderer (GmText, `[[dread]]`/`[[eerie]]`/…) and CSS intact, no server stripping — yet effects never appear.
- Root cause: the ONLY trigger was the GM choosing to emit a marker, and every later layer pushed it not to: the format rule says "SPARINGLY… if in doubt, leave it plain. Most turns should use none", and the 網文 voice block (added later, injected right above) is all restraint with a worked "good" example containing no markers. The model complied. Separately, the social-immunity and attack branches of `buildDiceDirective` returned before the SAN line was built, so fighting or pleading with a monster never even told the GM horror happened.
- Fix: server decides WHEN — any turn with a SAN check carries a "HORROR PEAK — TEXT EFFECT REQUIRED" line (strong/core/final → dread, obvious → eerie), built first so every branch includes it; the format rule names the exception. Safety net `ensureHorrorFx` (lib/ai/text-fx.ts) wraps the SAN trigger word if the GM still emitted none — only when that word is literally in the narration, never inside **bold**/other spans, never a 1-char word. `[fx]` log line per horror turn records GM compliance vs safety-net use.
- Rules: (a) a feature whose only trigger is "the model decides to" will decay as the prompt grows — give it a server-side trigger and a log line; (b) when adding a style layer with a worked example, check which existing opt-in behaviours the example silently teaches the model to drop; (c) an early `return` in a prompt builder silently drops every line built after it — build cross-cutting lines first.
- Files updated: lessons only.

### 2026-09-28 — Attacked a harmless NPC in front of another; both just watched and the story moved on
- Context: owner playtest. A (neutral — fights back if attacked) and B (friendly — 「從不攻擊」) in one room; the player attacked B.
- Symptom: B didn't fight back (as the owner expected), but neither B nor A reacted at all — the narration carried on as if nothing had happened.
- Root cause, three layers: (1) the GM was never told who else stood in the scene or how the victim behaves — ATTACK RESULT carries only hit/miss/damage, and the format rule made NPC reaction optional ("only when they genuinely add something"); (2) the code contradicted the editor: retaliation set `stance: "hostile"` on ANY attacked NPC, friendly included, so a server-resolved attack on B would have made B strike back; (3) natural phrasings 「打B」「用刀刺B」「給B一拳」 weren't attacks at all — bare single-char verbs are excluded from the keyword lists (打開/砍價/諷刺), so the turn fell through to free GM narration: no roll, no retaliation, no reaction. That B didn't fight back points at (3).
- Fix: `fightsBack()` in `lib/game/npc-combat.ts` — friendly never retaliates and `effectiveStance` ignores stale hostile stances on friendly NPCs; `detectNamedStrike` in `lib/game/resolution.ts` accepts single-char strike verbs ONLY when they touch a known name, with negation/prevention/delegation/hypothetical/subject/quoted-dialogue guards, and names the exact target; server-built SCENE REACTION directive (`lib/ai/scene-reaction.ts`) on every attack/damaging-spell turn: victim's reaction by disposition, known witnesses (placed at the node, alive, not hostile) must each react, nobody invents attacks; a VIOLENCE HAS WITNESSES system rule + NEVER ATTACKS roster tag cover GM-narrated violence. Logs: `[attack:detect]`, `[scene:reaction]`. Verified with a scratch tsx script (48 detection cases — 20 blows and 28 look-alikes that must not count — plus stance rules and every directive variant).
- Rules: (a) when a UI label promises a behaviour (「從不攻擊」), grep the engine for the code path that honours it — labels and code drift apart silently; (b) "the NPC didn't react" is usually "the server never told the GM the NPC was there" — make presence and stance explicit turn data; (c) a keyword gate that excludes ambiguous words should get a name-anchored second pass rather than silently dropping the most natural phrasing.
- Files updated: lessons only.

### 2026-10-08 — First structured AI playtest: half the "bugs" were fixes that never reached production
- Context: owner ran a Claude playtest (4 rooms, 29 turns, 23 findings) against lazyhk.com.
- Symptom: 「打X」「用刀刺X」「給X一拳」 skipped combat — the exact gap fixed on 09-28.
- Root cause: Vercel Production is promoted manually and sat on e79e168; the 09-28 fixes (2642eb8 horror fx, 4038e9a named strikes / NPC reactions) only ever deployed as Preview. Check with `gh api repos/kingting733/ai-trpg-platform/deployments` (environment + sha) before debugging a "still broken" report.
- Also fixed from the report: GM-flagged injury on someone combat already settled this turn (double damage) is dropped and logged `[injury]`; NPC HP no longer shown to players (wound state instead); SAN checks scan only GM narration (player text 「我是神…」 cost 14 SAN) and lost the bare 真相/儀式 keywords; epilogue may not credit a player character with deeds/lines they never took; weapons not held can't appear in an attack; sign-out is device-local; English system lines translated; location 發現 cards keep their line breaks; drawn card always enters the list; growth page states the real cap (SKILL_CAP 95).
- Rules: (a) before treating a playtest bug as new, confirm which commit Production runs; (b) any HP the server settled by dice this turn is final — a GM `injury` on the same person is a duplicate, never an addition; (c) player input never triggers mechanics that cost the player (SAN, damage) by its wording alone.
- Files updated: lessons only.

### 2026-10-08 — "Will an NPC event make two of the same NPC?" — three ways it could
- Context: owner asked whether NPC 出場事件 (encounters) plus NPC 位置設定 (placements) can duplicate an NPC; came up from playtest bug 8 (陳婆婆 at the gate while the player stood in 1404房間).
- Root cause, three independent gaps: (1) a fired encounter only told the GM to narrate the NPC in; the placement still had them at their old node — next turn they "vanished", attacks were refused as "elsewhere", and in split-party a second player at the placement node saw them simultaneously; (2) the encounter `at` gate read the legacy `current` mirror (= last MOVER), so an encounter for 走廊 fired on the turn of a player still in 房間 and was narrated into the wrong scene; (3) NPC HP state is keyed by exact name, so a GM injury on 「婆婆」 opened a second HP pool beside 陳婆婆 (and an npc_dead:陳婆婆 ending never fired).
- Fix: `evaluateEncounters(..., actorNode, roster)` gates on the acting character and records `LocationState.npc_moves[npcKey] = {at, row}` for PLACED NPCs; `npcNodeFromRows` honours the move while the placement row it was made under is still the last satisfied one (the creator's schedule wins once it moves on). Placement rows now group by canonical NPC key (id- and name-refs = one NPC). `matchInjuredNpc` (lib/game/resolution.ts) maps a GM injury target onto known NPCs: exact → unique containment → else "ambiguous" (dropped + logged) if it shares a 2-char chunk with a known name, "new" otherwise. Logs: `[npc:encounter]`, `[injury] mapped/dropped`. Verified with a scratch tsx script (34 cases). No DB migration (npc_moves lives in the location_state JSON).
- Rules: (a) when two systems can both "place" an entity, one must write into the other's state, or they will disagree; (b) anything stored in the legacy `current` mirror is the LAST MOVER, never "the acting character" — use positionOf/actorNode; (c) state keyed by a name the AI writes needs a canonicalising lookup, not exact match.
- Files updated: lessons only (+ docs/design/split-party-v1.md item 7).

### 2026-12-23 — Owner died in round 6 of their own scenario: a successful 閃避 that did nothing, and clues nobody could pick up
- Context: solo live playtest of 海洋公園規則怪談 (room c0acdfe3). Checked story_logs + Vercel logs first; every symptom was in the rows.
- Root causes: (1) 閃避 existed twice — the real reaction inside `resolveAttack`, and a player-chosen skill check whose result nothing read, so 「成功 — 及時避開了危險」 was followed by death; (2) evidence was only awarded after a PASSED check, but `resolveAction` asks for no check on 19 of the scenario's 20 取得方式, so doing exactly what the creator wrote awarded nothing; (3) the GM was told not to mention clue objects while `composeSceneChoices` put them on buttons; (4) the exit unlocked on the same round the enemy arrived, so the first blow was unavoidable; (5) 「員工通道」 in a clue's wording teleported the player to 員工休息室.
- Fix: 閃避 is passive only (DEX ÷ 3, shown in the attack line); `performedClues` awards without dice; `THINGS IN PLAIN SIGHT` + `unshownClueObjects` keep narration and buttons consistent; NPC `chase` setting (`startChases`/`arriveChasers`); server-written 逃往… option; ordinary searches drop GM-flagged injury.
- Rules: (a) if a roll is shown to the player, something must read its result; (b) test clue reachability through `resolveAction`, never by assuming the check passed — an earlier "20/20 clues reachable" claim did exactly that; (c) a hostile NPC attacks the round it is present, and a fired encounter MAKES it present — beat text cannot postpone that, so open the exit before it arrives; (d) snapshot who is in a room before moving anyone: arriving can flip the placement schedule.
- Files updated: lessons, `lib/ai/scenario-json-prompt.ts` (chase + the hostile rule).

### 2026-12-23 — A button offered 「撿起湖邊那張殘頁」 that no narration had ever mentioned
- Context: owner report with a screenshot. First check that paid off: Vercel runtime logs grouped by deployment — the game was running on the PREVIEW of the next version, which shares the database and looks identical, not on production where the first fix was live.
- Root causes: (1) the preview had none of 2ac7fba; (2) even on production the fix only guaranteed "not narrated → no button". Nothing guaranteed the object WAS narrated: the new THINGS IN PLAIN SIGHT line contradicted two older rules (「entering a room reveals ZERO clues」, 「reveal only what was earned」); (3) "already shown" was judged on all recent text, so 「告示」 at the gate counted for the notice in another building.
- Fix: object vs contents are separate in the prompt; `describeMissedSights` appends one sentence when the GM leaves a visible object out (logged as `[sights]`); `location_state.clues_shown` records it per clue; hidden or held objects are never volunteered; buttons that award without dice no longer show a skill number.
- Rules: (a) before debugging a "fix that did not work", confirm WHICH deployment served the request (`domain=` in the log line); (b) when adding a prompt rule, search the prompt for rules that forbid the same thing; (c) if a player must be told something, the server says it when the AI does not.

### 2026-12-24 — Clicking 祈願 three times in one tick charged the player more than once
- Context: found while testing the /pray redesign against a fake database; the old page had the same code.
- Root cause: the guard was React state (`if (working) return`). State only changes on the next render, so clicks in the same tick all saw `false` and each sent a paid request. The server charged each one correctly — they were real, separate prayers.
- Also fixed: the page ignored load errors, so a failed read showed 0 points and an empty shelf, which looks like lost items.
- Fix: a `useRef` lock taken before the first await; load errors are logged and shown with a retry.
- Rules: (a) any button that spends something needs a ref (or server-side idempotency), never state alone; (b) never render a failed read as zero.
- Files updated: lessons only.

### 2026-12-24 — The story machine gave green ticks to stories nobody could finish
- Context: owner asked two outside models (Astra, Carbon) whether the story engine really fits the game. Every finding below was reproduced before it was fixed. No real game had ever been played to an ending.
- Root causes: (1) the validator checked that ids EXIST, never that they can be REACHED — 18 deliberately broken stories passed with 0 warnings; (2) a critic that crashed, ran out of quota or answered in prose was read as "no findings" = approval, in three separate places; (3) in the old engine `evaluateUnlocks` ran only after TRAVEL, so an exit opening "one round after arriving" refused the player running for it; (4) the start node is never "arrived at", so its `on_enter` was never sent to any AI; (5) `visited` is shared, so one player at the exit ended the game for all; (6) 「走近查看告示」 counted as travel and read nothing, while 「拿職員卡」 worked through unbroken glass; (7) no code compared a gunshot with the bag.
- Fix: `walk.ts` plays every ending with the engine's own functions; `critic.ts` is the only reader of a verdict and no verdict = no pass (exit 3, one retry); unlocks are evaluated before travel and again at the handoff for the new round (the next version already did both; only the next player's buttons had to look one round ahead); the opening prompt gets the start node, with a round-1 backup line; `partyGathered` + `visited_by` for `visit:` in endings (⏳ line while waiting); `EvidenceDef.when` + `clueAvailable`; `opensFire` + `holdsFirearm` refuse a shot with a 400 before the turn is spent.
- Rules: (a) a validator must exercise the engine, not re-describe it; (b) in a gate, "no answer" is a failure, never a pass — and only one function may decide; (c) judge a player's move against the world as it is NOW: re-evaluate time-based state before the action, not after; (d) anything that fires "on arrival" needs a separate path for the place you start in; (e) `discovers` shows a place, it never opens it; (f) fetch before committing — the live version changed under this work the same afternoon, and the fixes had to be ported onto a rewritten turn engine, not text-merged.
- Files updated: lessons, `CLAUDE.md` map, `lib/ai/scenario-json-prompt.ts` (v1.1), `rubric.md`, story machine README, `.claude/skills/coc-story/references/engine-constraints.md`.

### 2026-12-30 — A checker that cannot tell said "fine"
- Context: the story machine's walk-through was asked whether every mission target can be done.
- Symptom: 6 of 8 deliberately broken scenarios passed; 回頭是岸 was "winnable in round 5" although its hearing opens in round 35.
- Root cause: an objective judged by the AI is only text. When no single place name was found in it, the walk-through took it as doable anywhere, at once.
- Fix: `walk.ts` reads official names (places, evidence, NPCs) from the text and checks each can be reached, taken or met in time; an objective naming none is reported as 無法確認. `checkScenarioQuality` now also refuses unreachable places, goals and endings.
- Rule: a checker needs three answers — yes, no, and cannot tell. Test it with scenarios broken on purpose AND good ones with awkward wording.
- File updated: lessons, story-machine README/rubric.

### 2026-12-30 — The story said "she gives you the card", the bag stayed empty
- Context: a blind playtest of 打烊補貨 as a player who did not know the story, then seven fixes in one pass (Carbon reviewed the plan).
- Root causes: (1) items were awarded only when the typed sentence matched the 取得方式; the GM narrated hand-overs the server never heard about; (2) 「特別」 was read as the refusal 「別」, and quoted speech counted as an action; (3) an AI failure kept every side effect of the turn and passed the turn on; (4) buttons were checked for the object but not for the item's own name; (5) a 撬開 way was free, like picking up paper; (6) `round:N` endings fired on the first player's action of round N.
- Fix: `clue-way.ts` splits a 取得方式 into ways and reads the player's clauses; the server lists what may change hands, the GM reports ids in `obtained`, `acceptObtained` decides (`[items:obtained]` in the log); a turn without narration is undone from a snapshot (`[turn:undo]`) and the client gets its text back; dice come from room + round + player, so a retry cannot re-roll; force ways take a STR check; failure endings wait for the round to finish.
- Rules: (a) when the GM can narrate a state change, give it a field to report it in and let the server accept or refuse; (b) a turn is all or nothing: no story, no cost; (c) if a turn can be retried, its dice must not change; (d) test matching with whole sentences people really type, wanted AND unwanted ones; (e) test what is hidden from players as well: buttons and scenery lines may not name what nobody has seen.
- Files updated: lessons, `CLAUDE.md` map, playtest README (+ `rules.mjs`), story-machine README (+ `pickup.ts`).
