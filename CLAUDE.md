# CLAUDE.md — ai-trpg-platform

Multiplayer AI-GM TRPG (Call of Cthulhu-style, zh-TW UI). Next.js 14 app router + Supabase (Postgres/RLS) + AI GM via DeepSeek/OpenAI/Anthropic-compatible APIs. Deployed on Vercel.

## The one architectural law
**Server decides; GM narrates.** All mechanical state (HP, dice, location, hostility, evidence, objectives, endings) is decided by pure code in `lib/game/*` and `app/api/gm/respond/route.ts`. The AI GM only narrates outcomes and may *propose* intent via validated JSON fields (`injury`, `items`, `move_to`, `npc_calmed`). Never let narration or client-side keyword scanning become an authority. Details: `docs/ai-ops/00-diagnosis.md` (P2).

## Before you code — 3 checks that prevent most wasted work
1. **"Sometimes works / does nothing" bug?** → Check Vercel logs (`[objectives:check]` etc.) and query the DB row FIRST. Silent-failure playbook: `docs/ai-ops/00-diagnosis.md` (P1).
2. **New DB column?** → Add a `supabase/migrations/*.sql` file AND tell the user to run it in the Supabase SQL editor. Migrations are never auto-applied.
3. **Changing matching/combat/objectives logic?** → No test suite exists. Verify pure functions with a scratchpad `node` script before commit (P3).

## Non-negotiables (every change)
- `npx tsc --noEmit` clean before every commit.
- Commit style: `fix:`/`feat:`/`tweak:`/`ui:`/`style:`/`observability:`/`docs:` prefix (this list is authoritative) + body explaining the root cause. Push with `git push -u origin <branch>` where branch = the one the session started on (`git branch --show-current`). Never push to `main` or switch branches without explicit user instruction.
- Scenarios can no longer be self-published: 送出審核 → `pending` → admin approves. The bar is `checkScenarioQuality` (it also refuses places, goals and endings nobody can reach, via `checkStory`); a DB trigger (`add_scenario_review.sql`) refuses any non-admin publish, so never "fix" a publish failure by writing status directly.
- Player-facing text is zh-TW. Never leak GM-internal info to players: 證物 render as neutral `📦 物品`, no clue counts, no objective checklists in player UI.
- Fuzzy matching must be conservative: prefer declining over guessing; use ambiguity guards (see `resolveFuzzyNpcTarget`, `resolveTravelIntent`).
- Any `catch {}` / empty-string fallback in an AI call path must log its cause (copy `callAI` in `lib/ai/objectives.ts`).
- UI theme tokens: gold `#c9a96e`, surfaces in `tailwind.config.ts` — match existing panels; don't invent colors.

## Map (where things live)
| Area | Files |
|---|---|
| Per-turn game engine (BIG, ~1400 lines — search, don't read whole) | `app/api/gm/respond/route.ts` |
| GM prompt + JSON contract | `lib/ai/gm.ts` |
| Shared prose voice (all AI narration) | `lib/ai/style.ts` |
| Which AI answers in-game calls (DeepSeek / GPT-6 Luna) + per-model request fields | `lib/ai/provider.ts`, choice stored via `lib/ai/settings.ts` |
| Dice/combat/fuzzy NPC targeting | `lib/game/resolution.ts` |
| Locations, travel, evidence | `lib/game/locations.ts` |
| 取得方式 (`how`) vs. what the player typed: pure text reading | `lib/game/clue-way.ts` |
| Dice per turn (a retried turn throws the same numbers) | `lib/server/turn-dice.ts` |
| Objectives (defs + AI judge) | `lib/game/objectives-def.ts`, `lib/ai/objectives.ts` |
| Endings (sole game-ending authority) | `lib/game/endings.ts` |
| Story machine: gate, critic reading, automatic walk-through | `scripts/story-machine/` (`validate.ts`, `critic.ts`, `walk.ts`) |
| 角色造型 look (cosmetic only, layered pictures in `public/look`) | `lib/game/look.ts`, `components/LookArt.tsx`, `components/Wardrobe.tsx`, `app/api/characters/[id]/look` |
| 劇本審核（發佈門檻 + 待審佇列） | `lib/game/scenario-quality.ts`, `app/api/scenarios/[id]/submit`, `app/api/admin/scenarios/[id]/review` |
| NPC identity / combat stance | `lib/game/npc.ts`, `lib/game/npc-combat.ts` |
| Inventory (soft, party-wide) | `lib/game/inventory.ts` |
| 幕間任務 interlude missions (24h idle, points, capped growth) | `lib/game/interlude.ts`, `app/api/interlude/*`, `components/InterludePanel.tsx` |
| Player room UI: logic / look (story, dice, party, pop-ups) | `app/rooms/[id]/page.tsx` / `components/RoomUI.tsx`, dice animation `components/DiceStage.tsx` (+ `dice3d.ts`), `.rm-*`/`.dc-*` in `app/globals.css` |
| Scenario editors | `app/scenarios/new/page.tsx`, `app/scenarios/[id]/edit/page.tsx`, `components/*Editor*.tsx` |
| 自動試玩檢查: two browser players play a whole game on a local copy, fake DB + fake AI. Run before every release: `node scripts/playtest/run.mjs` | `scripts/playtest/` (`README.md`) |
| DB migrations (run manually!) | `supabase/migrations/` |

## AI-ops docs (read when relevant, not all upfront)
- `docs/ai-ops/00-diagnosis.md` — top 3 failure patterns + playbooks (**read first when debugging**)
- `docs/ai-ops/01-model-routing.md` — when/how to delegate to subagents; verification rules
- `docs/ai-ops/02-judgment-rubric.md` — decision checklists (upgrade, stop, ask user, done-ness)
- `docs/ai-ops/03-delegation-prompts.md` — copy-paste subagent prompt templates
- `docs/ai-ops/04-maintenance-protocol.md` — how to update these docs + lessons log format
- `docs/ai-ops/05-letter-to-future-sessions.md` — context, decay risks, harness limits
- `docs/ai-ops/06-lessons.md` — append-only log of solved bugs and the rules they taught
- `docs/ai-ops/07-narrative-voice.md` — why the GM reads as AI and the 網文 voice spec (`lib/ai/style.ts`)
- `docs/design/security-hardening-pass.md` — **scheduled** RLS/service-role hardening pass; execute before any public test (see the doc; do not skip)
- `docs/playtest-plan.md` — browser playtest runbook (prereqs, version check, test list, Vercel logs, report format); **follow it when the user asks to 跑 playtest**
