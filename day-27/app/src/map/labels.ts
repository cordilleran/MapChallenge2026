// Label placement in screen pixels, shared by the river, lake and place labels.
// A river name sits on the straightest stretch of its line that is long enough for it: the window whose points
// stray least from the chord between its ends, preferring level stretches. A window that bends more than a few
// per cent of its length is refused, so a name never wraps round a bend.

export type Pt = [number, number];
export type Box = [number, number, number, number];

export const hits = (b: Box, boxes: Box[]) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);

// Points every `step` pixels along a polyline
export const resample = (pts: Pt[], step: number): Pt[] => {
  const out: Pt[] = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    let d = step - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
      d += step;
    }
    carry = seg - (d - step);
  }
  return out;
};

// The straightest window of length L (px), read left to right; null if none is straight enough.
export const straightest = (pts: Pt[], L: number, inside: (p: Pt) => boolean): Pt[] | null => {
  const step = 3;
  const r = resample(pts, step);
  const n = Math.ceil(L / step);
  if (r.length < n + 1) return null;
  let best: { s: number; score: number; dev: number } | null = null;
  for (let s = 0; s + n < r.length; s += 2) {
    const a = r[s], b = r[s + n];
    if (!inside(a) || !inside(b) || !inside(r[s + (n >> 1)])) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < L * 0.9) continue;   // the line doubles back inside the window
    let dev = 0;
    for (let k = s + 1; k < s + n; k++) {
      const d = Math.abs(dx * (r[k][1] - a[1]) - dy * (r[k][0] - a[0])) / len;
      if (d > dev) dev = d;
    }
    const tilt = Math.abs(Math.atan(dy / (dx || 1e-9)));   // 0 level to pi/2 upright
    const score = dev + tilt * 3;
    if (!best || score < best.score) best = { s, score, dev };
  }
  if (!best || best.dev > Math.max(2.5, L * 0.06)) return null;
  const w = r.slice(best.s, best.s + n + 1);
  return w[0][0] > w[w.length - 1][0] ? w.reverse() : w;
};

// A box around a run of points, padded by half the font size
export const boxOf = (pts: Pt[], pad: number): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
};

// Rough text width for the site fonts (Newsreader and IBM Plex Mono run about half an em a character)
export const textW = (s: string, fs: number, spacing = 0) => s.length * (fs * 0.5 + spacing);
