// Builds a private copy of the site that can only reach the two stand-ins, and
// starts it. The copy keeps no settings file, so no real key can end up in it.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const KEEP = /^(app|components|lib|types|public)\/|^(middleware\.ts|next\.config\.mjs|package\.json|postcss\.config\.mjs|tailwind\.config\.ts|tsconfig\.json)$/;

/** Copy what git knows about plus new files, and drop what is gone. */
function copySource(from, to) {
  const git = (...a) => execFileSync("git", ["-C", from, "-c", "core.quotepath=false", ...a], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter(Boolean);
  const files = [...new Set(git("ls-files", "-z", "-co", "--exclude-standard"))].filter((f) => KEEP.test(f) && !/(^|\/)\.env/.test(f) && existsSync(join(from, f))).sort();
  const list = join(to, ".copied.json"), hash = createHash("sha256");
  const before = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")) : [];
  const now = new Set(files);
  for (const f of before) if (!now.has(f)) rmSync(join(to, f), { force: true });
  for (const f of files) {
    const data = readFileSync(join(from, f)), out = join(to, f);
    hash.update(f).update(data);
    if (existsSync(out) && readFileSync(out).equals(data)) continue;
    mkdirSync(dirname(out), { recursive: true }); cpSync(join(from, f), out);
  }
  writeFileSync(list, JSON.stringify(files));
  return hash.digest("hex");
}

function modulesOf(repo) {
  for (let d = repo; ; d = dirname(d)) {
    if (existsSync(join(d, "node_modules/next/package.json"))) return join(d, "node_modules");
    if (dirname(d) === d) throw new Error("找不到 node_modules，請先在專案資料夾執行 npm install");
  }
}

export async function startSite({ repo, dir, port, dbPort, aiPort, anonKey, serviceKey, breakWith, breakName, onStep }) {
  mkdirSync(dir, { recursive: true });
  let version = copySource(repo, dir);
  if (breakWith) { breakWith(dir); version += `-${breakName}`; }
  const link = join(dir, "node_modules");
  if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(modulesOf(repo), link, "junction");
  // Only what Windows itself needs, plus the stand-ins: nothing is inherited.
  const keep = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "PATHEXT", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "NUMBER_OF_PROCESSORS"];
  const env = {
    ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${dbPort}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    AI_PROVIDER: "deepseek", AI_BASE_URL: `http://127.0.0.1:${aiPort}`, AI_MODEL: "playtest", AI_CLASSIFY_MODEL: "playtest", AI_API_KEY: "playtest",
  };
  const next = join(link, "next/dist/bin/next"), done = join(dir, ".next/playtest-version"), stamp = `${version}:${dbPort}:${anonKey}`;
  if (!existsSync(done) || readFileSync(done, "utf8") !== stamp) {
    onStep("建立測試用網站（程式有改，要一到兩分鐘）");
    rmSync(done, { force: true });
    const log = await new Promise((ok, no) => {
      const p = spawn(process.execPath, [next, "build"], { cwd: dir, env, windowsHide: true }); let out = "";
      p.stdout.on("data", (d) => out += d); p.stderr.on("data", (d) => out += d);
      p.on("exit", (code) => code ? no(Object.assign(new Error("網站建立失敗，這個版本放上去也會失敗"), { log: out })) : ok(out));
    });
    writeFileSync(join(dir, "build.log"), log); writeFileSync(done, stamp);
  }
  onStep("啟動測試用網站");
  const logs = [], app = spawn(process.execPath, [next, "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: dir, env, windowsHide: true });
  const add = (d) => logs.push(...d.toString().split("\n").filter((l) => l.trim()));
  app.stdout.on("data", add); app.stderr.on("data", add);
  const stop = () => app.exitCode === null && app.kill();
  for (let i = 0; i < 100; i++) {
    if (app.exitCode !== null) throw Object.assign(new Error("測試用網站開不起來"), { log: logs.join("\n") });
    try { await fetch(`http://127.0.0.1:${port}/login`); return { url: `http://127.0.0.1:${port}`, logs, stop }; } catch { await sleep(200); }
  }
  stop(); throw Object.assign(new Error("測試用網站太久沒有回應"), { log: logs.join("\n") });
}
