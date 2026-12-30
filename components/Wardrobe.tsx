"use client";
// 換裝間: pick a face, hair, clothes, an accessory and a backdrop for one card.
import { useEffect, useRef, useState } from "react";
import { Dices, Undo2, X } from "lucide-react";
import { LookArt, LookBackdrop, CROP_HEAD, type Crop } from "@/components/LookArt";
import {
  LOOK_JOBS, LOOK_SLOTS, jobLook, partsFor, randomLook, switchStyle,
  type Look, type LookSlot,
} from "@/lib/game/look";

const THUMB: Record<LookSlot, Crop> = {
  base: [28, 14, 46], hair: [20, 6, 62], fit: [14, 34, 66], face: [28, 14, 46], bg: [0, 0, 100],
};
type Tab = "jobs" | LookSlot;
const TABS: { key: Tab; zh: string }[] = [{ key: "jobs", zh: "職業" }, ...LOOK_SLOTS];
const same = (a: Look, b: Look) => JSON.stringify(a) === JSON.stringify(b);

/** `onSave` returns an error message to show, or null when it worked. */
export function Wardrobe({ name, occupation, look, onSave, onClose }: {
  name: string; occupation: string | null; look: Look | null;
  onSave: (look: Look) => Promise<string | null>; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState<Look>(() => look ?? jobLook(occupation, "b"));
  const [past, setPast] = useState<Look[]>([]);
  const [tab, setTab] = useState<Tab>("jobs");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    const before = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => { document.documentElement.style.overflow = before; };
  }, []);

  const change = (next: Look) => {
    if (same(next, now)) return;
    setPast((p) => [...p, now]);
    setNow(next);
  };
  const undo = () => {
    if (past.length === 0) return;
    setNow(past[past.length - 1]);
    setPast(past.slice(0, -1));
  };

  async function save() {
    setSaving(true); setProblem(null);
    const err = await onSave(now);
    setSaving(false);
    if (err) setProblem(err); else ref.current?.close();
  }

  const slot = LOOK_SLOTS.find((s) => s.key === tab);
  // The person's own occupation comes first.
  const jobs = [...LOOK_JOBS].sort((a, b) => Number(b === occupation) - Number(a === occupation));

  return (
    <dialog ref={ref} className="card-detail wardrobe" aria-label={`${name}的造型`} onClose={onClose}
      onCancel={(e) => { if (saving) e.preventDefault(); }}>
      <div className="wd-in">
        <header className="wd-head">
          <h2 className="font-serif font-black text-xl text-[#f0e6cf] truncate min-w-0">{name}的造型</h2>
          <button type="button" disabled={saving} onClick={() => ref.current?.close()} aria-label="關閉" className="icon-btn"><X size={20} /></button>
        </header>

        <div className="wd-left">
          <div className="wd-stage"><LookArt look={now} small={false} /></div>
          <div className="wd-tools">
            <div role="group" aria-label="性別" className="rm-seg">
              {([["b", "男"], ["f", "女"]] as const).map(([v, zh]) => (
                <button key={v} type="button" aria-pressed={now.style === v} onClick={() => change(switchStyle(now, v))}>{zh}</button>
              ))}
            </div>
            <button type="button" className="wd-tool" onClick={() => { let n; do n = randomLook(now.style); while (same(n, now)); change(n); }}><Dices size={17} />隨機</button>
            <button type="button" className="wd-tool" disabled={past.length === 0} onClick={undo}><Undo2 size={17} />上一步</button>
            <span className="wd-mini" title="房間裡的大小"><LookArt look={now} crop={CROP_HEAD} /></span>
          </div>
        </div>

        <div className="wd-right">
          <div className="wd-tabs" role="group" aria-label="選擇零件">
            {TABS.map((t) => (
              <button key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>{t.zh}</button>
            ))}
          </div>
          <div key={tab + now.style} className="wd-opts">
            {!slot && jobs.map((j) => {
              const l = jobLook(j, now.style);
              return <button key={j} type="button" aria-pressed={same(l, now)} onClick={() => change(l)}><LookArt look={l} crop={[14, 6, 72]} />{j}</button>;
            })}
            {slot && !slot.need && (
              <button type="button" aria-pressed={now[slot.key] === null} onClick={() => change({ ...now, [slot.key]: null })}><span className="look wd-none" />無</button>
            )}
            {slot && partsFor(slot.key, now.style).map(([id, zh]) => (
              <button key={id} type="button" aria-pressed={now[slot.key] === id} onClick={() => change({ ...now, [slot.key]: id })}>
                {slot.key === "bg"
                  ? <span className={`look look-${id}`}><LookBackdrop bg={id} small /></span>
                  : <LookArt look={{ style: now.style, bg: "sand", base: now.base, [slot.key]: id }} crop={THUMB[slot.key]} />}
                {zh}
              </button>
            ))}
          </div>
        </div>

        <footer className="wd-foot">
          {problem && <p role="alert" className="text-sm text-red-300 mb-2">{problem}</p>}
          <button type="button" disabled={saving} onClick={save}
            className="w-full h-12 rounded-lg bg-gold hover:bg-gold-light text-surface-dark font-serif font-bold text-base disabled:opacity-60">
            {saving ? "儲存中" : "儲存造型"}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
