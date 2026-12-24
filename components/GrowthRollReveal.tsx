"use client";

import { useState } from "react";
import { Dices } from "lucide-react";
import { DiceStage, growthStep } from "@/components/DiceStage";

export interface Growth {
  skillName?: string;
  d100?: number;
  old?: number;
  gain?: number;
  new?: number;
  capped?: boolean;
}

/** Click-to-roll reveal of the interlude growth check. The result is already
 *  decided by the server (stored in `growth`); this only plays the dice — a CoC
 *  experience check passes when the roll is OVER the current skill value. */
export function GrowthRollReveal({ growth, onRevealed }: { growth: Growth; onRevealed: () => void }) {
  const [rolling, setRolling] = useState(false);
  const was = growth.old ?? 0, now = (growth.gain ?? 0) > 0 ? growth.new ?? was : was;
  if (rolling) return <DiceStage steps={[growthStep(growth.skillName ?? "技能", growth.d100 ?? 0, was, now)]} onDone={onRevealed} />;
  return (
    <div className="grid gap-4 justify-items-center text-center">
      <p className="text-sm text-zinc-300">擲出高於 <b className="text-zinc-100">{was}</b>，「{growth.skillName}」就會 +1</p>
      <button type="button" onClick={() => setRolling(true)} className="il-btn w-full">
        <Dices size={19} strokeWidth={2} aria-hidden />擲成長骰
      </button>
    </div>
  );
}
