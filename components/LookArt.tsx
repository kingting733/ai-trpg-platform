// An investigator's 造型, drawn as stacked pictures. Fills its parent.
import { lookLayers, type Look, type LookStyle } from "@/lib/game/look";

/** Which part of the picture shows: [x, y, size] in % of its width. */
export type Crop = readonly [x: number, y: number, size: number];
export const CROP_BUST: Crop = [5, 7, 90];
export const CROP_HEAD: Crop = [25, 15, 50];

/** A plain colour, except 維港夜, which is a picture. */
export function LookBackdrop({ bg, small }: { bg: string; small: boolean }) {
  // eslint-disable-next-line @next/next/no-img-element
  return bg === "bg_city" ? <img src={`/look/${small ? "s/" : ""}bg_city.webp`} alt="" className="look-bg" /> : null;
}

export function LookArt({ look, crop = CROP_BUST, small = true, className = "" }: {
  look: Partial<Look> & { style: LookStyle; bg: string }; crop?: Crop; small?: boolean; className?: string;
}) {
  const [x, y, size] = crop;
  return (
    <span className={`look look-${look.bg} ${className}`} aria-hidden>
      <LookBackdrop bg={look.bg} small={small} />
      <span className="look-body" style={{ transform: `scale(${100 / size}) translate(${-x}%,${-y}%)` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {lookLayers(look, small).map((src) => <img key={src} src={src} alt="" decoding="async" />)}
      </span>
    </span>
  );
}
