// Running the AI CLIs, in one place so the run loop and the story chat share
// the same behaviour — and the same Windows workarounds.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile, type ChildProcess } from "node:child_process";

export interface Usage {
  step: string; round: number; model: string;
  input: number; output: number; cacheRead: number; cacheWrite: number;
  total: number; costUsd: number | null;
}

/**
 * On Windows a bare "bash" usually resolves to C:\Windows\System32\bash.exe,
 * which is WSL: a separate Linux where neither claude nor codex is installed
 * or logged in. Git Bash sees the real ones, so look for it explicitly.
 */
function findBash(): string {
  if (process.env.STORY_MACHINE_BASH) return process.env.STORY_MACHINE_BASH;
  if (process.platform !== "win32") return "bash";
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")];
  for (const r of roots) {
    const p = r && path.join(r, "Git", "bin", "bash.exe");
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error("找不到 Git Bash。請安裝 Git for Windows，或用 STORY_MACHINE_BASH 指定 bash.exe 的位置。");
}

/** An empty folder outside the repo. The chat runs here so the CLI does not
 *  load the repo's CLAUDE.md or wander through its files on every message. */
export function neutralCwd(): string {
  const d = path.join(os.tmpdir(), "story-machine-cwd");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function spawnShell(cmd: string, cwd: string): ChildProcess {
  // Plain output only: some terminals force colour on, and the colour codes
  // land in the middle of the text the usage and login checks read.
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR; delete env.CLICOLOR_FORCE;
  const child = spawn(findBash(), ["-c", cmd], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  // Decode as a stream: a Chinese character split across two chunks would
  // otherwise turn into replacement characters.
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  // A command that exits without draining stdin makes the pending write fail
  // with EPIPE; unhandled, that takes the whole server down. The close handler
  // reports the real outcome.
  child.stdin!.on("error", () => {});
  return child;
}

/** Stop the command and everything it started. On Windows killing the shell
 *  alone leaves the CLI running and still using up quota. */
export function killTree(child: ChildProcess | null) {
  if (!child?.pid) return;
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {});
  else child.kill("SIGTERM");
}

/** Run a short command through the same shell the AI steps use, so the status
 *  panel can never disagree with what a real step will find. */
export function probe(cmd: string): Promise<{ code: number; out: string }> {
  return new Promise((res) => {
    let child: ChildProcess;
    try { child = spawnShell(cmd, neutralCwd()); }
    catch (e: any) { return res({ code: 1, out: String(e?.message ?? e) }); }
    let out = "";
    const timer = setTimeout(() => killTree(child), 15000);
    child.stdout!.on("data", (s) => { out += s; });
    child.stderr!.on("data", (s) => { out += s; });
    child.on("error", (e) => { clearTimeout(timer); res({ code: 1, out: String(e) }); });
    child.on("close", (code) => { clearTimeout(timer); res({ code: code ?? 1, out: out.trim() }); });
    child.stdin!.end();
  });
}

/** `claude -p --output-format json` wraps the answer in an envelope that also
 *  carries token counts. Text mode gives nothing. Accept both. */
export function unwrapClaude(out: string): { text: string; usage: Partial<Usage>; error?: string } | null {
  const t = out.trim();
  if (!t.startsWith("{")) return null;
  try {
    const j = JSON.parse(t);
    if (!j || j.type !== "result" || typeof j.result !== "string") return null;
    const u = j.usage || {};
    // Claude Code also runs a small helper model, sometimes listed first: name the one that wrote the most.
    const model = Object.entries((j.modelUsage || {}) as Record<string, { outputTokens?: number }>)
      .sort((a, b) => (Number(b[1]?.outputTokens) || 0) - (Number(a[1]?.outputTokens) || 0))[0]?.[0] || "claude";
    return {
      text: j.result,
      error: j.is_error ? String(j.result || "claude 回報錯誤") : undefined,
      usage: {
        model,
        input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0,
        cacheRead: Number(u.cache_read_input_tokens) || 0, cacheWrite: Number(u.cache_creation_input_tokens) || 0,
        costUsd: typeof j.total_cost_usd === "number" ? j.total_cost_usd : null,
      },
    };
  } catch { return null; }
}

/** codex prints "tokens used" then the number (and "model: …") on stderr. Total only. */
export function parseCodexUsage(stderr: string): Partial<Usage> | null {
  const m = /tokens used\s*\n?\s*([\d,]+)/i.exec(stderr);
  if (!m) return null;
  const model = /^model:\s*(\S+)/m.exec(stderr)?.[1] || "codex";
  return { model, total: Number(m[1].replace(/,/g, "")) || 0 };
}

/** The codex models this machine's account can pick, newest first. Codex keeps
 *  the list itself, so it does not go stale the way a hard-coded one did. */
export function codexModels(): string[] {
  try {
    const f = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "models_cache.json");
    const j = JSON.parse(fs.readFileSync(f, "utf-8"));
    const list = (Array.isArray(j?.models) ? j.models : [])
      .filter((m: any) => m?.visibility === "list" && typeof m.slug === "string" && /^[\w.-]+$/.test(m.slug))
      .sort((a: any, b: any) => (a.priority ?? 99) - (b.priority ?? 99))
      .map((m: any) => m.slug as string);
    if (list.length) return list;
  } catch (e) {
    console.error("[story-machine] 讀不到 codex 的模型清單，改用內建清單：", (e as Error).message);
  }
  return ["gpt-6.2-sol", "gpt-6.2-astra"];
}
