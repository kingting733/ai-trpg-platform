"use client";
// The throw itself: two ten-sided dice, a 1-to-100 line and one word. Display
// only — every number was rolled on the server; the dice are posed to land on it.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { LAND, paint, type Mood, type Throw } from "@/components/dice3d";

export interface DiceStep {
  label: string;                                // 潛行、理智…
  roll: number; target: number; over?: boolean; // over: 成長要「高於」才過
  verdict: string; mood: Mood; note?: string;
  look: keyof typeof LOOKS;
  gain?: string; loss?: string;                 // 傷害 6 / 生命 −4
}
const LOOKS = {
  normal: { skins: ["gold", "dark"], from: 1, motion: "throw" },
  foe:    { skins: ["blood", "soot"], from: -1, motion: "throw" },
  nerve:  { skins: ["bone", "dark"], from: 1, motion: "teeter" },
  spell:  { skins: ["spell", "night"], from: 1, motion: "float" },
} satisfies Record<string, Pick<Throw, "skins" | "from" | "motion">>;
const TINT: Record<Mood, string> = { crit: "240,217,156", ok: "212,184,122", bad: "125,117,101", fumble: "208,87,75" };
const lengthOf = (s: DiceStep) => LAND[LOOKS[s.look].motion] + (s.gain || s.loss ? 1700 : 1300);

/** Plays the throws in order, then calls onDone. A tap skips ahead. */
export function DiceStage({ steps, onVerdict, onDone }: { steps: DiceStep[]; onVerdict?: (s: DiceStep) => void; onDone: () => void }) {
  const [at, setAt] = useState(0);
  const [landed, setLanded] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null), tapped = useRef(false);
  // Callers may pass fresh arrays and functions every render; a throw must not restart.
  const live = useRef({ steps, onVerdict, onDone });
  live.current = { steps, onVerdict, onDone };
  const step = steps[Math.min(at, steps.length - 1)];

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { live.current.onDone(); return; }
    // The story waits for the dice, so they must always finish: a background
    // tab stops drawing frames, but this timer still runs.
    const all = live.current.steps.reduce((sum, s) => sum + lengthOf(s), 0);
    const limit = setTimeout(() => live.current.onDone(), all + 1500);
    return () => clearTimeout(limit);
  }, []);

  useEffect(() => {
    const el = canvas.current, g = el?.getContext("2d"), s = live.current.steps[at];
    if (!el || !g || !s) return;
    const look = LOOKS[s.look], land = LAND[look.motion], end = lengthOf(s);
    const t: Throw = { ...look, skins: [look.skins[0], look.skins[1]], from: look.from as 1 | -1, roll: s.roll, mood: s.mood, tint: TINT[s.mood], ghost: s.look === "nerve" && s.mood === "fumble" };
    let start = performance.now(), raf = 0, shown = false, w = 0, h = 0;
    tapped.current = false;
    const frame = (now: number) => {
      if (tapped.current) { tapped.current = false; start = now - (shown ? end : land); }
      if (el.clientWidth !== w || el.clientHeight !== h) {
        const dpr = Math.min(3, window.devicePixelRatio || 1);
        w = el.clientWidth; h = el.clientHeight; el.width = w * dpr; el.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      const ms = Math.max(0, now - start);
      paint(g, w, h, ms, t);
      if (ms >= land && !shown) { shown = true; setLanded(true); live.current.onVerdict?.(s); }
      if (ms >= end) {
        if (at + 1 < live.current.steps.length) { setLanded(false); setAt(at + 1); } else live.current.onDone();
        return;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [at]);

  return (
    <button type="button" className={`dc ${landed ? `dc-${step.mood}` : ""}`} onClick={() => { tapped.current = true; }}
      aria-label={landed ? `${step.label}擲出 ${step.roll}，${step.verdict}` : `${step.label}擲骰中，點一下直接看結果`}
      style={{ "--roll": step.roll, "--need": step.target } as CSSProperties}>
      <canvas ref={canvas} className="dc-table" />
      <span className="dc-line" key={`${at}${landed}`}>
        {landed ? <><b className="dc-num">{step.roll}</b><b className="dc-word">{step.verdict}</b></>
          : <span className="dc-ask">{step.label}，{step.over ? `要高於 ${step.target}` : `要 ${step.target} 以下`}</span>}
      </span>
      <span className={`dc-rule ${step.over ? "is-over" : ""}`}><i /><em>{step.target}</em>{landed && <u />}</span>
      <span className="dc-note">{landed && <>{step.note}{step.gain && <b className="is-good">{step.gain}</b>}{step.loss && <b>{step.loss}</b>}</>}</span>
    </button>
  );
}

/** The growth check runs the other way round: the roll has to be HIGHER. */
export const growthStep = (name: string, roll: number, was: number, now: number): DiceStep => ({
  label: name, roll, target: was, over: true, look: "normal",
  verdict: now > was ? "變強了" : "沒有變", mood: now > was ? "crit" : "bad",
  gain: now > was ? `${name} ${was} → ${now}` : undefined,
});
