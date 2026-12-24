// Two ten-sided dice (tens + units) drawn on a plain canvas: real d10 shape,
// real numbering, and they always come to rest on the number they are given.
type V = [number, number, number];
type M = [V, V, V]; // rows
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mulV = (m: M, v: V): V => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const mul = (a: M, b: M): M => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j])) as unknown as M;
function rot(axis: V, t: number): M {
  const [x, y, z] = norm(axis), c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [[c + x * x * k, x * y * k - z * s, x * z * k + y * s], [y * x * k + z * s, c + y * y * k, y * z * k - x * s], [z * x * k - y * s, z * y * k + x * s, c + z * z * k]];
}

// Pentagonal trapezohedron: ten flat kites, five round each point.
const C36 = Math.cos(Math.PI / 5), H = 0.98, h = (H * (1 - C36)) / (1 + C36);
const ring: V[] = Array.from({ length: 10 }, (_, i) => [Math.cos((i * Math.PI) / 5), i % 2 ? -h : h, Math.sin((i * Math.PI) / 5)]);
interface Face { pts: V[]; n: V; u: V; r: V; c: V }
const FACES: Face[] = Array.from({ length: 10 }, (_, i) => {
  const top = i < 5, k = top ? i * 2 : (i - 5) * 2 + 1, apex: V = [0, top ? H : -H, 0];
  const a = ring[k], tip = ring[(k + 1) % 10], b = ring[(k + 2) % 10];
  const u = norm(add(apex, tip, -1));
  let n = norm(cross(add(a, tip, -1), add(b, tip, -1)));
  if (dot(n, tip) < 0) n = [-n[0], -n[1], -n[2]];
  return { pts: [apex, a, tip, b], n, u, r: cross(u, n), c: add(tip, add(apex, tip, -1), 0.4) };
});
const DIGIT = [0, 8, 2, 6, 4, 9, 1, 7, 3, 5]; // which number sits on each face

export interface Skin { body: V; ink: string; edge: string }
export const SKINS: Record<string, Skin> = {
  gold:  { body: [201, 169, 110], ink: "#20170a", edge: "255,240,196" },
  dark:  { body: [58, 47, 30],    ink: "#ecd9ac", edge: "212,184,122" },
  bone:  { body: [221, 207, 171], ink: "#2a2114", edge: "255,250,232" },
  blood: { body: [122, 42, 36],   ink: "#f0e6cf", edge: "240,138,127" },
  soot:  { body: [44, 24, 21],    ink: "#f08a7f", edge: "208,87,75" },
  spell: { body: [82, 62, 104],   ink: "#efe2fb", edge: "201,176,224" },
  night: { body: [36, 28, 47],    ink: "#c9b0e0", edge: "201,176,224" },
};

function restPose(digit: number, lean: number, yaw: number): M {
  const f = FACES[DIGIT.indexOf(digit)];
  const N = norm([lean, 0.27, 1]);
  let U: V = [Math.sin(yaw), Math.cos(yaw), 0];
  U = norm(add(U, N, -dot(U, N)));
  const R = cross(U, N), S = [f.r, f.u, f.n], D = [R, U, N];
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => D[0][i] * S[0][j] + D[1][i] * S[1][j] + D[2][i] * S[2][j])) as unknown as M;
}

const LIGHT = norm([-0.45, 0.75, 0.9]);
const HALF = norm(add(LIGHT, [0, 0, 1]));
const CRACK = [[-0.95, 0.12], [-0.68, 0.2], [-0.56, -0.1], [-0.34, -0.2], [-0.24, -0.44], [0.06, -0.4], [0.16, -0.62], [0.5, -0.66]];
const BRANCH = [[0.06, -0.4], [0.36, -0.3], [0.52, 0.02], [0.44, 0.3], [0.66, 0.52]];

interface Look { skin: Skin; tens: boolean; dim: number; glow: number; crack: number; tint: string; ghost: number }
function drawDie(g: CanvasRenderingContext2D, m: M, x: number, y: number, s: number, o: Look) {
  const P = (v: V): [number, number] => [x + v[0] * s, y - v[1] * s];
  g.save(); g.lineJoin = "round";
  if (o.glow > 0) { g.shadowColor = `rgba(${o.tint},${0.85 * o.glow})`; g.shadowBlur = 34 * o.glow; }
  const seen = FACES.map((f, i) => ({ f, i, n: mulV(m, f.n) })).filter((q) => q.n[2] > 0.01).sort((a, b) => a.n[2] - b.n[2]);
  const hull = new Path2D();
  for (const { f, i, n } of seen) {
    const pts = f.pts.map((p) => P(mulV(m, p))), path = new Path2D();
    pts.forEach(([a, b], k) => (k ? path.lineTo(a, b) : path.moveTo(a, b))); path.closePath(); hull.addPath(path);
    const lit = 0.36 + 0.62 * Math.max(0, dot(n, LIGHT)), spec = Math.pow(Math.max(0, dot(n, HALF)), 30) * 0.13;
    const shade = (k: number) => { const q = lit * k * (1 - 0.5 * o.dim); const grey = (o.skin.body[0] + o.skin.body[1] + o.skin.body[2]) / 3;
      return `rgb(${o.skin.body.map((c) => Math.min(255, Math.round((c + (grey - c) * o.dim * 0.75) * q + 255 * spec * (1 - o.dim)))).join(",")})`; };
    const grad = g.createLinearGradient(pts[0][0], pts[0][1], pts[2][0], pts[2][1]);
    grad.addColorStop(0, shade(0.86)); grad.addColorStop(0.7, shade(1.06)); grad.addColorStop(1, shade(0.95));
    g.fillStyle = grad; g.fill(path);
    g.strokeStyle = `rgba(${o.skin.edge},${(0.2 + 0.4 * n[2]) * (1 - 0.6 * o.dim)})`; g.lineWidth = Math.max(0.8, s * 0.022); g.stroke(path);
  }
  g.shadowBlur = 0; g.shadowColor = "transparent";
  for (const { f, i, n } of seen) {
    if (n[2] < 0.12) continue;
    const r = mulV(m, f.r), u = mulV(m, f.u), c = P(mulV(m, f.c));
    const text = o.tens ? `${DIGIT[i]}0` : `${DIGIT[i]}`;
    g.save();
    g.transform(r[0] * s, -r[1] * s, -u[0] * s, u[1] * s, c[0], c[1]); g.scale(0.01, 0.01);
    g.font = `700 ${o.tens ? 50 : 62}px Inter, "Segoe UI", sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.globalAlpha = Math.min(1, n[2] * 1.5) * (1 - 0.35 * o.dim);
    g.fillStyle = `rgba(${o.skin.edge},.35)`; g.fillText(text, 1.4, 4.6);
    g.fillStyle = o.skin.ink; g.fillText(text, 0, 3);
    if (o.ghost > 0) { g.globalAlpha *= 0.5 * o.ghost; g.fillStyle = "#d0574b"; g.fillText(text, 9 * o.ghost * Math.sin(performance.now() / 60), 3 - 5 * o.ghost); }
    if (!o.tens && (DIGIT[i] === 6 || DIGIT[i] === 9)) { g.globalAlpha = 0.8 * n[2]; g.fillStyle = o.skin.ink; g.fillRect(-13, 29, 26, 4); }
    g.restore();
  }
  if (o.crack > 0) {
    g.clip(hull);
    for (const [line, from] of [[CRACK, 0], [BRANCH, 0.5]] as [number[][], number][]) {
      const t = Math.max(0, (o.crack - from) / (1 - from)) * (line.length - 1); if (t <= 0) continue;
      const p = new Path2D(); p.moveTo(x + line[0][0] * s, y - line[0][1] * s);
      for (let k = 1; k < line.length && k - 1 < t; k++) { const q = Math.min(1, t - k + 1), a = line[k - 1], b = line[k]; p.lineTo(x + (a[0] + (b[0] - a[0]) * q) * s, y - (a[1] + (b[1] - a[1]) * q) * s); }
      g.strokeStyle = "rgba(240,138,127,.55)"; g.lineWidth = s * 0.11; g.stroke(p); g.strokeStyle = "#0c0704"; g.lineWidth = s * 0.06; g.stroke(p);
    }
  }
  g.restore();
}

export type Mood = "crit" | "ok" | "bad" | "fumble";
export interface Throw {
  roll: number; skins: [string, string]; from: 1 | -1; motion: "throw" | "teeter" | "float";
  mood: Mood; tint: string; ghost?: boolean;
}
export const LAND = { throw: 1300, teeter: 2050, float: 1950 };

// [start, end, height] of each hop, as a share of the throw.
const HOPS: [number, number, number][] = [[-0.26, 0.26, 92], [0.26, 0.54, 44], [0.54, 0.74, 17], [0.74, 0.88, 5]];
const hop = (t: number) => { for (const [a, b, top] of HOPS) if (t >= a && t < b) { const q = (t - a) / (b - a); return 4 * top * q * (1 - q); } return 0; };
const ease = (t: number) => 1 - Math.pow(1 - t, 2.3);

/** Paint the moment `ms` after the throw started. */
export function paint(g: CanvasRenderingContext2D, w: number, ht: number, ms: number, t: Throw) {
  g.clearRect(0, 0, w, ht);
  const land = LAND[t.motion], after = Math.max(0, ms - land), k = Math.min(1, after / 320);
  const s = Math.min(52, ht * 0.26), cx = w / 2, cy = ht * 0.56, seed = t.roll * 7.13;
  const rgb = t.tint, good = t.mood === "ok" || t.mood === "crit";

  // The pool of lamplight on the table answers the result.
  const pool = g.createRadialGradient(cx, cy + s * 0.5, 0, cx, cy + s * 0.5, w * 0.42), base = t.motion === "float" ? "201,176,224" : "201,169,110";
  const hue = after > 0 ? (t.mood === "bad" ? "125,117,101" : rgb) : base, strength = after > 0 ? (t.mood === "bad" ? 0.07 : 0.13 + 0.14 * k * Math.exp(-after / 900)) : 0.12;
  pool.addColorStop(0, `rgba(${hue},${strength})`); pool.addColorStop(1, `rgba(${hue},0)`);
  g.save(); g.translate(0, cy * 0.45); g.scale(1, 0.55); g.fillStyle = pool; g.fillRect(0, -ht, w, ht * 4); g.restore();
  g.save(); g.globalCompositeOperation = "destination-out"; const fade = g.createLinearGradient(0, ht * 0.78, 0, ht); fade.addColorStop(0, "rgba(0,0,0,0)"); fade.addColorStop(1, "#000"); g.fillStyle = fade; g.fillRect(0, ht * 0.78, w, ht); const lid = g.createLinearGradient(0, 0, 0, ht * 0.25); lid.addColorStop(0, "#000"); lid.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = lid; g.fillRect(0, 0, w, ht * 0.25); g.restore();

  if (t.motion === "float") rune(g, cx, cy + s * 0.55, s * 2.5, ms, land, after, rgb);

  const n = t.roll % 100, digits = [Math.floor(n / 10), n % 10];
  if (t.mood === "crit" && after > 0) {
    for (const [d, sp] of [[0, 1], [130, 0.75]]) { const q = Math.min(1, Math.max(0, after - d) / 800); if (q > 0 && q < 1) { g.strokeStyle = `rgba(${rgb},${0.7 * (1 - q) * sp})`; g.lineWidth = 2.5 * (1 - q) + 0.5; g.beginPath(); g.ellipse(cx, cy + s * 0.5, s + q * w * 0.4, (s + q * w * 0.4) * 0.42, 0, 0, 7); g.stroke(); } }
  }
  if (t.mood === "fumble" && !t.ghost && after > 0) {
    const q = Math.min(1, after / 600); g.strokeStyle = `rgba(${rgb},${0.6 * (1 - q * 0.55)})`; g.lineWidth = 1.4; // the table splits under them
    for (let i = 0; i < 7; i++) { const a = i * 0.9 + 0.35, L = s * (1.5 + ((i * 37) % 10) / 6) * (1 - Math.pow(1 - q, 3)); g.beginPath(); g.moveTo(cx + Math.cos(a) * s, cy + s * 0.55 + Math.sin(a) * s * 0.4);
      g.lineTo(cx + Math.cos(a + 0.1) * (s + L * 0.5), cy + s * 0.55 + Math.sin(a + 0.1) * (s + L * 0.5) * 0.42); g.lineTo(cx + Math.cos(a - 0.06) * (s + L), cy + s * 0.55 + Math.sin(a - 0.06) * (s + L) * 0.42); g.stroke(); }
  }

  const dice = [0, 1].map((i) => {
    const side = i ? 1 : -1, ex = cx + side * s * 1.13, ey = cy + (i ? 3 : -2), pose = restPose(digits[i], side * 0.1, side * -0.07 + ((t.roll * (i + 3)) % 7 - 3) * 0.018);
    let x = ex, y = ey, z = 0, m = pose;
    if (t.motion === "float") {
      const q = Math.min(1, ms / land), drop = Math.max(0, (q - 0.8) / 0.2), up = Math.min(1, q / 0.3), rise = (1 - Math.pow(1 - up, 3)) * (1 - drop * drop) * 30;
      const orbit = 9 * Math.pow(1 - Math.min(1, q / 0.8), 2) , r = s * (1.13 + 0.32 * up * (1 - drop));
      x = cx + side * Math.cos(orbit) * r; y = cy + side * Math.sin(orbit) * r * 0.4 + (ey - cy); z = rise + Math.sin(ms / 170 + i * 2) * 3 * up * (1 - drop);
      m = mul(rot([0.4 * side, 1, 0.35], (1 - Math.pow(q, 0.75)) * 15 * side), pose);
      if (q >= 1) { z = 0; m = pose; }
    } else {
      const dur = 1300 - (i ? 0 : 130), q = Math.min(1, Math.max(0, ms - i * 0) / dur), p = ease(q), far = (w * 0.5 + 90) * t.from;
      x = ex + far * (1 - p); y = ey + (1 - p) * (62 - i * 34); z = hop(q);
      const turn = (Math.abs(far) * (1 - p)) / (s * 0.92);
      m = mul(rot([(0.35 + (seed % 1) * 0.3) * side, 1, 0.12], -turn * t.from), mul(rot([0, 0, 1], (1 - p) * 2.4 * side), pose));
      if (t.motion === "teeter" && i === 1 && ms > dur * 0.8) { // cannot decide which way to fall
        const v = Math.min(1, (ms - dur * 0.8) / (land - dur * 0.8)), a = Math.sin(v * Math.PI * 5) * 0.52 * Math.pow(1 - v, 1.15) * Math.min(1, v * 8);
        m = mul(rot([0.15, 1, 0], a), m); x += a * s * 0.55; z += Math.abs(a) * 6;
      }
    }
    return { x, y, z, m, i };
  });
  if (t.mood === "crit" && after > 0) { const a = Math.min(1, after / 260), l = Math.sin(a * Math.PI) * 9; dice.forEach((d) => { d.z += l; }); }
  for (const d of dice) {
    const q = d.z / 92, sy = d.y + s * 0.8;
    g.save(); g.translate(d.x + q * 16, sy); g.scale(1, 0.3); const R = s * (1.12 + q * 0.7), sh = g.createRadialGradient(0, 0, R * 0.3, 0, 0, R);
    sh.addColorStop(0, `rgba(0,0,0,${0.75 - q * 0.45})`); sh.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = sh; g.beginPath(); g.arc(0, 0, R, 0, 7); g.fill(); g.restore();
  }
  dice.sort((a, b) => a.y - b.y).forEach((d) => drawDie(g, d.m, d.x, d.y - d.z, s * (1 + d.z * 0.0022), {
    skin: SKINS[t.skins[d.i]], tens: d.i === 0, tint: rgb, dim: t.mood === "bad" ? 0.8 * k : t.mood === "fumble" ? 0.3 * k : 0,
    glow: good ? k * (t.mood === "crit" ? 0.95 : 0.4) * (0.55 + 0.45 * Math.exp(-after / 700)) : t.mood === "fumble" ? 0.5 * k : 0,
    crack: t.mood === "fumble" && !t.ghost ? Math.min(1, after / 420) : 0, ghost: t.ghost && after > 0 ? Math.max(0, 1 - after / 1100) : 0,
  }));

  if (t.mood === "crit" && after > 0) for (let i = 0; i < 34; i++) { // sparks
    const r1 = Math.abs(Math.sin(i * 91.7 + seed)), r2 = Math.abs(Math.sin(i * 47.3 + seed * 2)), life = 700 + r1 * 700, q = after / life; if (q >= 1) continue;
    const a = -Math.PI * (0.08 + 0.84 * ((i + r2) / 34)), v = 60 + r1 * 120, px = cx + Math.cos(a) * (s * 1.2 + v * (1 - Math.pow(1 - q, 2))), py = cy + Math.sin(a) * (s * 0.6 + v * 0.75 * (1 - Math.pow(1 - q, 2))) + 60 * q * q;
    g.fillStyle = `rgba(${rgb},${1 - q})`; g.beginPath(); g.arc(px, py, (1 + r2 * 1.7) * (1 - q * 0.6), 0, 7); g.fill();
  }
}

function rune(g: CanvasRenderingContext2D, x: number, y: number, R: number, ms: number, land: number, after: number, rgb: string) {
  const q = Math.min(1, ms / land), a = Math.min(1, q * 3) * (after ? Math.max(0.25, 1 - after / 1200) : 1), hue = after ? rgb : "201,176,224";
  g.save(); g.translate(x, y); g.scale(1, 0.36); g.strokeStyle = `rgba(${hue},${0.55 * a})`; g.lineWidth = 1.6;
  g.beginPath(); g.arc(0, 0, R, -1.57, -1.57 + Math.min(1, q * 1.6) * 6.284); g.stroke();
  g.beginPath(); g.arc(0, 0, R * 0.8, 1.57, 1.57 + Math.min(1, q * 1.6) * 6.284); g.stroke();
  g.rotate(ms / 1500);
  g.beginPath(); for (let i = 0; i <= 7; i++) { const b = (i * 3 * 2 * Math.PI) / 7; i ? g.lineTo(Math.cos(b) * R * 0.8, Math.sin(b) * R * 0.8) : g.moveTo(Math.cos(b) * R * 0.8, Math.sin(b) * R * 0.8); } g.strokeStyle = `rgba(${hue},${0.32 * a})`; g.stroke();
  for (let i = 0; i < 28; i++) { const b = (i * Math.PI) / 14, L = i % 4 ? 0.87 : 0.94; g.beginPath(); g.moveTo(Math.cos(b) * R * 0.84, Math.sin(b) * R * 0.84); g.lineTo(Math.cos(b) * R * L, Math.sin(b) * R * L); g.stroke(); }
  g.restore();
}
