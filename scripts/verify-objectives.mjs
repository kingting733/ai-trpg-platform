// Pure-function verification script for lib/ai/objectives.ts (no network, no DB).
// Run: node scripts/verify-objectives.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

/**
 * Load `lib/ai/objectives.ts` directly via TypeScript transpilation so tests
 * exercise the real source module offline without any database or network access.
 */
function loadObjectivesModule() {
  const tsPath = path.join(repoRoot, "lib", "ai", "objectives.ts");
  const source = fs.readFileSync(tsPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: tsPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });

  const mod = { exports: {} };
  const stubRequire = (specifier) => {
    if (specifier === "@/lib/ai/settings") {
      return {
        thinkingFragment: async () => ({}),
      };
    }
    throw new Error(`Unexpected runtime import in offline test: ${specifier}`);
  };

  const wrapper = vm.runInThisContext(
    `(function (exports, require, module) {\n${outputText}\n})`,
    { filename: tsPath }
  );
  wrapper(mod.exports, stubRequire, mod);
  return mod.exports;
}

const {
  applyVerdict,
  mergeObjectiveProgress,
  extractJSON,
  appendPendingObjectiveTurn,
  buildObjectiveJudgeUserPrompt,
  MAX_PENDING_OBJECTIVE_TURNS,
  PENDING_TURN_NARRATION_MAX,
} = loadObjectivesModule();

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(`  ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
}

const OBJECTIVES = [
  { id: "obj_a", text: "燒毀血書", required: true },
  { id: "obj_b", text: "在四個角落各放一撮米", required: true },
  { id: "obj_c", text: "向陳伯問出真相", required: false },
];

// ── 1. applyVerdict patch correctness ─────────────────────────────────────────

test("applyVerdict: patch contains only entries added or changed on this turn", () => {
  const initial = {
    obj_a: { done: false, round: null, character: null, note: "舊筆記" },
    obj_c: { done: false, round: null, character: null, note: "不變的筆記" },
  };
  const res = applyVerdict(
    OBJECTIVES,
    initial,
    { completed: ["obj_a"], notes: { obj_b: "已放米：東北角（1/4）" } },
    "阿強",
    4
  );

  assert.equal(res.changed, true);
  assert.deepEqual(Object.keys(res.patch).sort(), ["obj_a", "obj_b"]);
  assert.deepEqual(res.patch.obj_a, { done: true, round: 4, character: "阿強", note: null });
  assert.deepEqual(res.patch.obj_b, {
    done: false,
    round: null,
    character: null,
    note: "已放米：東北角（1/4）",
  });
  assert.equal("obj_c" in res.patch, false);
  assert.deepEqual(res.progress.obj_c, initial.obj_c);
});

test("applyVerdict: already-done objective is not re-emitted in patch", () => {
  const initial = {
    obj_a: { done: true, round: 2, character: "嘉欣", note: null },
  };
  const res = applyVerdict(
    OBJECTIVES,
    initial,
    { completed: ["obj_a"], notes: {} },
    "阿強",
    5
  );

  assert.equal(res.changed, false);
  assert.deepEqual(res.patch, {});
  assert.deepEqual(res.progress.obj_a, initial.obj_a);
});

test("applyVerdict: note on an already-done (or newly-done) objective is ignored", () => {
  const initial = {
    obj_a: { done: true, round: 2, character: "嘉欣", note: null },
  };
  const res = applyVerdict(
    OBJECTIVES,
    initial,
    {
      completed: ["obj_b"],
      notes: {
        obj_a: "不應寫入已完成目標",
        obj_b: "同回合完成也不應保留筆記",
      },
    },
    "阿強",
    6
  );

  assert.equal(res.changed, true);
  assert.deepEqual(res.patch, {
    obj_b: { done: true, round: 6, character: "阿強", note: null },
  });
  assert.equal(res.progress.obj_a.note, null);
  assert.equal(res.progress.obj_b.note, null);
});

test("applyVerdict: identical trimmed note is a no-op and omitted from patch", () => {
  const initial = {
    obj_b: { done: false, round: null, character: null, note: "已放米：東北角（1/4）" },
  };
  const res = applyVerdict(
    OBJECTIVES,
    initial,
    { completed: [], notes: { obj_b: "  已放米：東北角（1/4）  " } },
    "阿強",
    4
  );

  assert.equal(res.changed, false);
  assert.deepEqual(res.patch, {});
});

test("applyVerdict: unknown objective ids are ignored in both completed and notes", () => {
  const initial = {};
  const res = applyVerdict(
    OBJECTIVES,
    initial,
    { completed: ["obj_hallucinated"], notes: { obj_ghost: "假進度" } },
    "阿強",
    3
  );

  assert.equal(res.changed, false);
  assert.deepEqual(res.patch, {});
  assert.deepEqual(res.progress, {});
});

test("applyVerdict: does not mutate the caller's input progress map", () => {
  const initial = {
    obj_b: { done: false, round: null, character: null, note: "1/4" },
  };
  const snapshot = JSON.stringify(initial);
  applyVerdict(
    OBJECTIVES,
    initial,
    { completed: ["obj_a"], notes: { obj_b: "2/4" } },
    "阿強",
    5
  );

  assert.equal(JSON.stringify(initial), snapshot);
});

// ── 2. Merge semantics (simulating public.merge_objective_progress SQL rule) ──

test("mergeObjectiveProgress: concurrent stale patch {B: done} onto {A: done} keeps both A and B", () => {
  const dbStateAfterPlayerA = {
    obj_a: { done: true, round: 3, character: "阿強", note: null },
  };
  // Player B's turn started before Player A's judge finished, so Player B only emits patch {obj_b: done}.
  const playerBPatch = {
    obj_b: { done: true, round: 4, character: "嘉欣", note: null },
  };

  const merged = mergeObjectiveProgress(dbStateAfterPlayerA, playerBPatch);
  assert.deepEqual(merged, {
    obj_a: { done: true, round: 3, character: "阿強", note: null },
    obj_b: { done: true, round: 4, character: "嘉欣", note: null },
  });
});

test("mergeObjectiveProgress: patch attempting {A: {done: false}} cannot undo A once A is done", () => {
  const dbState = {
    obj_a: { done: true, round: 3, character: "阿強", note: null },
  };
  const staleNoteOrRevertPatch = {
    obj_a: { done: false, round: null, character: null, note: "過時進度筆記" },
  };

  const merged = mergeObjectiveProgress(dbState, staleNoteOrRevertPatch);
  assert.equal(merged.obj_a.done, true);
  assert.equal(merged.obj_a.round, 3);
  assert.equal(merged.obj_a.character, "阿強");
  assert.equal(merged.obj_a.note, null);
});

test("mergeObjectiveProgress: completion patch upgrades an incomplete note entry to done", () => {
  const dbState = {
    obj_b: { done: false, round: null, character: null, note: "已放米（3/4）" },
  };
  const completionPatch = {
    obj_b: { done: true, round: 7, character: "嘉欣", note: null },
  };

  const merged = mergeObjectiveProgress(dbState, completionPatch);
  assert.deepEqual(merged.obj_b, { done: true, round: 7, character: "嘉欣", note: null });
});

// ── 3. extractJSON regression guard & comment stripping ───────────────────────

test("extractJSON: clean response returns byte-identically (regression guard)", () => {
  const raw = '{"completed":["obj_a"],"progress":{"obj_b":"已放米：東北角（1/4）"}}';
  const extracted = extractJSON(raw);
  assert.equal(extracted, raw);
  assert.deepEqual(JSON.parse(extracted), {
    completed: ["obj_a"],
    progress: { obj_b: "已放米：東北角（1/4）" },
  });
});

test("extractJSON: clean markdown-fenced response returns byte-identically", () => {
  const inner = '{"completed":[],"progress":{}}';
  const raw = "```json\n" + inner + "\n```";
  const extracted = extractJSON(raw);
  assert.equal(extracted, inner);
  assert.deepEqual(JSON.parse(extracted), { completed: [], progress: {} });
});

test("extractJSON: response with trailing // comment now parses", () => {
  const raw = '{"completed":["obj_a"],"progress":{}}  // both may be empty';
  const extracted = extractJSON(raw);
  assert.deepEqual(JSON.parse(extracted), { completed: ["obj_a"], progress: {} });
});

test("extractJSON: multi-line response with inline // and /* */ comments parses", () => {
  const raw = `{
    // judge output
    "completed": ["obj_a"], // completed this turn
    "progress": {
      "obj_b": "已放米（2/4）" /* cumulative */
    }
  } // end`;
  const extracted = extractJSON(raw);
  assert.deepEqual(JSON.parse(extracted), {
    completed: ["obj_a"],
    progress: { obj_b: "已放米（2/4）" },
  });
});

test("extractJSON: JSON string value containing // is not corrupted in clean JSON", () => {
  const raw = '{"completed":[],"progress":{"obj_b":"線索見 https://example.com/a//b — 備註 // 勿刪"}}';
  const extracted = extractJSON(raw);
  assert.equal(extracted, raw);
  assert.equal(
    JSON.parse(extracted).progress.obj_b,
    "線索見 https://example.com/a//b — 備註 // 勿刪"
  );
});

test("extractJSON: JSON string value containing // and escaped quotes is preserved when stripping real comments", () => {
  const raw = `{
    "completed": [], // none done
    "progress": {
      "obj_b": "摘錄 \\"https://example.com//clue\\" // 仍保留 /* 內文 */" // trailing comment
    }
  }`;
  const extracted = extractJSON(raw);
  assert.equal(
    JSON.parse(extracted).progress.obj_b,
    '摘錄 "https://example.com//clue" // 仍保留 /* 內文 */'
  );
});

// ── 4. Pending-turn bounding & prompt placement ───────────────────────────────

test("appendPendingObjectiveTurn: appending a 4th unjudged turn keeps only the most recent 3", () => {
  assert.equal(MAX_PENDING_OBJECTIVE_TURNS, 3);
  let queue = [];
  for (let r = 1; r <= 4; r++) {
    queue = appendPendingObjectiveTurn(queue, {
      round: r,
      actor: `玩家${r}`,
      action: `行動${r}`,
      narration: `敘事${r}`,
    });
  }

  assert.equal(queue.length, 3);
  assert.deepEqual(
    queue.map((t) => t.round),
    [2, 3, 4]
  );
});

test("appendPendingObjectiveTurn: truncates narration to 600 chars and does not mutate input array", () => {
  const existing = [{ round: 1, actor: "阿強", action: "調查", narration: "短敘事" }];
  const longNarration = "霧".repeat(950);
  const next = appendPendingObjectiveTurn(existing, {
    round: 2,
    actor: "嘉欣",
    action: "燒毀信件",
    narration: longNarration,
  });

  assert.equal(existing.length, 1);
  assert.equal(next.length, 2);
  assert.equal(next[1].narration.length, PENDING_TURN_NARRATION_MAX);
  assert.equal(PENDING_TURN_NARRATION_MAX, 600);
});

test("buildObjectiveJudgeUserPrompt: pending turns sit AFTER THIS TURN and outside RECENT STORY", () => {
  const prompt = buildObjectiveJudgeUserPrompt(
    OBJECTIVES,
    ["舊紀錄1", "舊紀錄2"],
    "我行去走廊",
    "嘉欣",
    "嘉欣走進陰暗的走廊。",
    {},
    [{ round: 2, actor: "阿強", action: "我燒毀血書", narration: "血書在火焰中化為灰燼。" }]
  );

  const recentIdx = prompt.indexOf("RECENT STORY (context only — do NOT judge completion from this):");
  const thisTurnIdx = prompt.indexOf("THIS TURN —");
  const pendingIdx = prompt.indexOf("EARLIER TURNS THAT WERE NEVER JUDGED");
  const questionIdx = prompt.indexOf("Which objectives were ACTUALLY completed");

  assert.ok(recentIdx !== -1 && thisTurnIdx !== -1 && pendingIdx !== -1 && questionIdx !== -1);
  assert.ok(recentIdx < thisTurnIdx, "RECENT STORY must precede THIS TURN");
  assert.ok(thisTurnIdx < pendingIdx, "EARLIER TURNS must sit after THIS TURN, not under RECENT STORY");
  assert.ok(pendingIdx < questionIdx, "EARLIER TURNS must precede the closing question");
});

test("buildObjectiveJudgeUserPrompt: omits EARLIER TURNS heading when pendingTurns is empty", () => {
  const prompt = buildObjectiveJudgeUserPrompt(
    OBJECTIVES,
    ["舊紀錄1"],
    "我觀察四周",
    "阿強",
    "四周一片寂靜。",
    {},
    []
  );

  assert.equal(prompt.includes("EARLIER TURNS THAT WERE NEVER JUDGED"), false);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed}).`);
if (failed > 0) {
  process.exit(1);
}
