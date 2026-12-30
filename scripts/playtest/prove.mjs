// Is the check itself still awake? Break a private copy in every known way,
// three at a time, and make sure the right line turns red each time.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BREAKS } from "./breaks.mjs";

const only = process.argv.slice(2), queue = Object.entries(BREAKS).filter(([n]) => !only.length || only.includes(n));
const run = fileURLToPath(new URL("./run.mjs", import.meta.url));
let blind = 0;
await Promise.all([4400, 4410, 4420].map(async (port) => {
  for (let next; (next = queue.shift());) {
    const [name, b] = next;
    const out = await new Promise((ok) => { let t = ""; const p = spawn(process.execPath, [run, "--break", name, "--port", String(port)], { windowsHide: true }); p.stdout.on("data", (d) => t += d); p.stderr.on("data", (d) => t += d); p.on("exit", () => ok(t)); });
    const red = out.split("\n").filter((l) => l.startsWith("  ✗ ")), hit = red.find((l) => l.includes(b.expect));
    if (!hit) blind++;
    console.log(`${hit ? "✓ 抓到了" : "✗ 沒抓到"}　${b.what}${hit ? `\n     ${hit.trim().slice(0, 160)}` : `\n${red.join("\n") || out.slice(-600)}`}`);
  }
}));
console.log(blind ? `\n有 ${blind} 種壞法沒抓到，檢查程式需要修。` : "\n每一種壞法都抓到了。");
process.exit(blind ? 1 : 0);
