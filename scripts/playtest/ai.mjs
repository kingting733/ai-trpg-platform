// Stands in for the storytelling AI: same address format as DeepSeek, fixed
// answers, no cost. It tells the calls apart by what the game asks for.
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { EPILOGUE, OPENING, SCENES, choicesFor } from "./story.mjs";

export async function startAi({ port }) {
  const asked = [], problems = [];
  let turn = 0, menus = 0;
  // Answers prepared by a check, used before the fixed story: "fail" = the AI
  // is out of order, or { scene, data } = say exactly this.
  const script = [];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { res.writeHead(400).end(); return; }
    const text = body.messages.map((m) => m.content).join("\n"), head = body.messages[0].content.slice(0, 400);
    const say = (kind, content) => {
      asked.push(kind);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    };
    if (body.stream) {
      asked.push("故事");
      const said = script.shift();
      if (said === "fail") { res.writeHead(500).end("{}"); return; }
      const scene = said ? said.scene ?? "店裡很安靜。" : SCENES[turn] ?? `雨還在下。\n\n燈塔裡很安靜，這是第 ${turn + 1} 段。`;
      const data = { npc_exits: [], choices: choicesFor(turn + 1), memory: [`第 ${turn + 1} 段的事`], injury: null, items: { acquired: [], consumed: [] }, move_to: null, npc_calmed: null, ...said?.data };
      if (!said) turn++;
      const whole = `${scene}\n<<<DATA>>>\n${JSON.stringify(data)}`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Small uneven pieces, so markers and the data line arrive cut in half.
      for (let i = 0; i < whole.length; i += 7) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: whole.slice(i, i + 7) } }] })}\n\n`);
        await sleep(35);
      }
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (head.includes("starting a multiplayer TRPG adventure")) return say("開場", JSON.stringify({ scene: OPENING, choices: choicesFor(0) }));
    if (head.includes("建議行動")) return say("選項", JSON.stringify(choicesFor(++menus)));
    if (head.includes("objective-completion judge")) return say("目標", '{"completed":[],"progress":{}}');
    if (head.includes("closing epilogue")) return say("結局", JSON.stringify({ title: "天亮之前", summary: EPILOGUE }));
    if (head.includes("ending-condition detector")) return say("結局判斷", '{"triggered":false,"type":null,"title":null,"summary":null}');
    if (text.includes("story archivist")) return say("摘要", "SITUATION: 隊伍在燈塔\nDISCOVERED: 看守日誌\nUNRESOLVED: 最後一頁\nTHREAT: none yet");
    // Not an error of the game: a new kind of AI call this check does not know yet.
    problems.push(`遊戲問了一種測試用 AI 不認得的問題：${head.slice(0, 80).replace(/\s+/g, " ")}`);
    say("不認得", "{}");
  });
  await new Promise((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok));
  return { asked, problems, script, stop: () => { server.closeAllConnections(); server.close(); } };
}
