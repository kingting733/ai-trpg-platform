#!/usr/bin/env node
/**
 * Story machine — turn a full story into a game-ready scenario JSON by looping
 * a WRITER LLM, this deterministic VALIDATOR, and a CRITIC LLM until the
 * result clears the platform's own import + publish checks.
 *
 *   npm run story-machine -- writer-prompt  <story.md>                     > prompt.txt
 *   npm run story-machine -- extract  --story <story.md> < model-output.txt > scenario.json
 *   npm run story-machine -- condense-prompt <story.md> [targetChars]       > prompt.txt
 *   npm run story-machine -- validate       <scenario.json> [--out report.json]
 *   npm run story-machine -- critic-prompt  <story.md> <scenario.json> <report.json>
 *   npm run story-machine -- fix-prompt     <story.md> <scenario.json> <report.json> <critic.json>
 *   npm run story-machine -- gate           <report.json> <critic.json>
 *   npm run story-machine -- fun-prompt     <story.md> <scenario.json>       > prompt.txt
 *   npm run story-machine -- finalize       <round.json> [--decisions out.md] > scenario.json
 *
 * run.sh in this folder chains these with `claude -p` / `codex exec`. The
 * subcommands are separate on purpose: any one of them can be swapped for a
 * different CLI, a web UI, or a human, without touching the others.
 */
import fs from "node:fs";
import { extractFirstJSON } from "@/lib/ai/import-scenario";
import { readCritic, roundPasses } from "./critic";
import { validateScenarioJson, renderReport, type MachineReport } from "./validate";
import { writerPrompt, criticPrompt, fixPrompt, funPrompt, condensePrompt, injectStory, finalizeScenario } from "./prompts";

function read(p: string): string {
  return fs.readFileSync(p, "utf-8");
}

function readStdin(): string {
  return fs.readFileSync(0, "utf-8");
}

function die(msg: string): never {
  console.error(msg);
  process.exit(2);
}

function loadReport(p: string): MachineReport {
  const r = JSON.parse(read(p));
  if (!r || !Array.isArray(r.blocking)) die(`${p} 不是驗證器報告。`);
  return r;
}

const [cmd, ...args] = process.argv.slice(2);

switch (cmd) {
  case "writer-prompt": {
    const [story] = args;
    if (!story) die("用法：writer-prompt <story.md>");
    process.stdout.write(writerPrompt(read(story)));
    break;
  }
  case "extract": {
    // --story <file>: the writer leaves a placeholder in full_story; put the
    // real text in here so the model never has to echo it.
    const [flag, storyPath] = args;
    const raw = readStdin().trim();
    if (!raw) die("stdin 是空的——模型沒有輸出任何東西。");
    let json: string;
    try {
      const parsed = JSON.parse(extractFirstJSON(raw));
      if (flag === "--story" && storyPath) injectStory(parsed, read(storyPath));
      json = JSON.stringify(parsed, null, 2);
    } catch (e) {
      die(`模型輸出裡找不到合法的 JSON：${e instanceof Error ? e.message : e}\n--- 前 300 字 ---\n${raw.slice(0, 300)}`);
    }
    process.stdout.write(json + "\n");
    break;
  }
  case "validate": {
    const [file, flag, outPath] = args;
    if (!file) die("用法：validate <scenario.json> [--out report.json]");
    let parsed: unknown;
    try {
      parsed = JSON.parse(read(file));
    } catch (e) {
      const r: MachineReport = { ok: false, blocking: [`JSON 無法解析：${e instanceof Error ? e.message : e}`], warnings: [], info: [], counts: null };
      if (flag === "--out" && outPath) fs.writeFileSync(outPath, JSON.stringify(r, null, 2));
      console.log(renderReport(r));
      process.exit(1);
    }
    const r = validateScenarioJson(parsed);
    if (flag === "--out" && outPath) fs.writeFileSync(outPath, JSON.stringify(r, null, 2));
    console.log(renderReport(r));
    process.exit(r.ok ? 0 : 1);
  }
  case "critic-prompt": {
    const [story, scenario, report] = args;
    if (!story || !scenario || !report) die("用法：critic-prompt <story.md> <scenario.json> <report.json>");
    process.stdout.write(criticPrompt(read(story), read(scenario), loadReport(report)));
    break;
  }
  case "fix-prompt": {
    const [story, scenario, report, critic] = args;
    if (!story || !scenario || !report || !critic) die("用法：fix-prompt <story.md> <scenario.json> <report.json> <critic.json>");
    process.stdout.write(fixPrompt(read(story), read(scenario), loadReport(report), read(critic)));
    break;
  }
  case "condense-prompt": {
    const [story, target] = args;
    if (!story) die("用法：condense-prompt <story.md> [targetChars]");
    process.stdout.write(condensePrompt(read(story), Number(target) || 12000));
    break;
  }
  case "fun-prompt": {
    const [story, scenario] = args;
    if (!story || !scenario) die("用法：fun-prompt <story.md> <scenario.json>");
    process.stdout.write(funPrompt(read(story), read(scenario)));
    break;
  }
  case "finalize": {
    // Strip the audit trail out of the GM-facing JSON; save it beside.
    const [file, flag, outPath] = args;
    if (!file) die("用法：finalize <round.json> [--decisions decisions.md]");
    const parsed = JSON.parse(read(file));
    const decisions = finalizeScenario(parsed);
    if (flag === "--decisions" && outPath) fs.writeFileSync(outPath, decisions + "\n");
    process.stdout.write(JSON.stringify(parsed, null, 2) + "\n");
    break;
  }
  case "gate": {
    const [report, critic] = args;
    if (!report || !critic) die("用法：gate <report.json> <critic.json>");
    const r = loadReport(report);
    const c = readCritic(fs.existsSync(critic) ? read(critic) : "");
    const pass = roundPasses(r.ok, c);
    console.log(
      `${pass ? "✅ 通過" : "❌ 未通過"}：驗證器阻斷 ${r.blocking.length}、驗證器警告 ${r.warnings.length}、評審必修 ${c.blocking.length}、評審建議 ${c.suggestions.length}`
    );
    if (c.problem) console.log(`⚠ ${c.problem}沒有評審就不算通過。`);
    // 3 = the scenario itself is clean, only the review is missing: ask the
    // critic again instead of sending the writer back to work.
    process.exit(pass ? 0 : r.ok && c.problem ? 3 : 1);
  }
  default:
    die(`未知的子命令「${cmd ?? ""}」。可用：writer-prompt | extract | validate | critic-prompt | fix-prompt | condense-prompt | fun-prompt | finalize | gate`);
}
