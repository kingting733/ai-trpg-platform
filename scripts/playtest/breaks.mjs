// Ways to break the private copy on purpose. Each one must make the check fail;
// one that still passes means the check has gone blind.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const swap = (file, from, to) => (dir) => {
  const path = join(dir, file), text = readFileSync(path, "utf8");
  if (!text.includes(from)) throw new Error(`${file} 改過了，breaks.mjs 找不到要弄壞的地方：${from}`);
  writeFileSync(path, text.replace(from, to));
};
const PAGE = "app/rooms/[id]/page.tsx", ROOM = "components/RoomUI.tsx", TURN = "app/api/gm/respond/route.ts";
/** `expect` = the words of the check that has to notice. */
export const BREAKS = {
  "no-choices": { what: "選項不見了", expect: "選項有出現", apply: swap(PAGE, "const showChoices = canAct &&", "const showChoices = !canAct &&") },
  "no-dice": { what: "骰子動畫不播", expect: "骰子動畫", apply: swap(ROOM, "if (!roll?.requires_check) return [];", "if (!roll?.requires_check || Date.now() > 0) return [];") },
  "wrong-number": { what: "骰子顯示的數字和伺服器不同", expect: "骰子的數字", apply: swap(ROOM, "roll: roll.d100_roll, target: roll.target,", "roll: (roll.d100_roll % 100) + 1, target: roll.target,") },
  "stuck-turn": { what: "永遠輪不到下一位", expect: "換", apply: swap(TURN, "current_turn_player_id: nextPlayerId,", "current_turn_player_id: user.id,") },
  "missing-column": { what: "程式寫入資料庫沒有的欄位", expect: "資料庫沒有拒絕", apply: swap(TURN, "roll_result: roll,", "roll_result: roll, not_migrated_yet: 1,") },
  "covered": { what: "輸入列蓋住選項", expect: "沒有被擋住", apply: (dir) => appendFileSync(join(dir, "app/globals.css"), "\n.rm-dock{margin-top:-120px;position:relative;z-index:9}\n") },
};
