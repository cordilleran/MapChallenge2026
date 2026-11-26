// Shared pieces for the genre B-side pages. Audio clock, data loading, week lookup, ice frames, base map.
// Projection and frame constants follow the published Wheel page (arctic-bside/src/app.html) so the ice reads the same.
"use strict";
const GV = {};
GV.$ = id => document.getElementById(id);
const RM = matchMedia("(prefers-reduced-motion: reduce)"); GV.reduced = RM.matches; RM.addEventListener("change", e => { GV.reduced = e.matches; GV.seek && GV.seek(GV.now()); });
GV.getJ = async u => { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); };
GV.gz = async u => { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); const s = (await r.text()).trim(), a = atob(s), b = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) b[i] = a.charCodeAt(i);
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()); };
GV.undelta = dt => { const t = new Float64Array(dt.length); let s = 0; for (let i = 0; i < dt.length; i++) { s += dt[i]; t[i] = s / 1000; } return t; };
// first index with t[i] >= x (t sorted)
GV.lower = (t, x) => { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; } return lo; };

// ---------- clock: seconds -> bar, week (following the rubato edges), fraction ----------
// Times here are data time: 0 = the start of the first ice year. A page whose audio opens with a prelude (D.pre_s > 0) runs
// from -pre_s; the player converts to and from audio time, so ?t= and the clock show what the listener hears.
GV.where = (D, t) => {
  const nb = D.years.length, end = nb * D.bar_s;
  if (t < 0) return { b: 0, k: 0, coda: false, pre: true, t, f: 0 };
  if (t >= end) return { b: nb - 1, k: D.per - 1, coda: true, t };
  const b = Math.max(0, Math.min(nb - 1, Math.floor(t / D.bar_s))), frac = t / D.bar_s - b, e = D.edges[b];
  let k = 0; while (k < D.per - 1 && frac >= e[k + 1]) k++;
  return { b, k, coda: false, t, f: b * D.per + k };
};
// time of week (b, k): start, or mid-week (safer for seeking: an mp3 seek can land a few ms early)
GV.weekT = (D, b, k) => (b + D.edges[b][k]) * D.bar_s;
GV.weekMid = (D, b, k) => (b + (D.edges[b][k] + D.edges[b][k + 1]) / 2) * D.bar_s;
// pulse position inside the bar (0..52), following the rubato
GV.pulse = (D, t) => { const b = Math.max(0, Math.min(D.years.length - 1, Math.floor(t / D.bar_s))), fr = t / D.bar_s - b, e = D.edges[b]; let k = 0;
  while (k < D.per - 1 && fr >= e[k + 1]) k++; return { b, p: k + Math.max(0, Math.min(1, (fr - e[k]) / (e[k + 1] - e[k]))) }; };
// the week an event belongs to, by the render's own rules (Fable review 11-26):
//   wheel-loop events (wheel, horn, drop, octave) sit on the sixteenth nearest week w's pulse, so round the pulse;
//   groove events (sea hits, lead, deep, floor) are on sixteenth k, week floor(52 k / 128); jittered hits snap back to k first.
GV.wheelWeek = (D, t) => { if (t < -D.bar_s / 256 || t > D.years.length * D.bar_s) return -1; let { b, p } = GV.pulse(D, t), w = Math.round(p);
  if (w >= D.per) { b++; w -= D.per; } return b >= D.years.length ? -1 : b * D.per + w; };
GV.step = (D, t) => { let { b, p } = GV.pulse(D, t), k = Math.round(p * 128 / D.per); if (k >= 128) { b++; k -= 128; } return { b, k }; };
GV.grooveWeek = (D, t) => { if (t < -D.bar_s / 256 || t > D.years.length * D.bar_s) return -1; const { b, k } = GV.step(D, t); return b >= D.years.length ? -1 : b * D.per + Math.min(D.per - 1, Math.floor(D.per * k / 128)); };
// a sea drummer's pattern, as euclid() in arctic_genre_full.py
GV.euclid = (k, rot) => Array.from({ length: 16 }, (_, i) => ((i + rot) * k) % 16 < k);
// width of a canvas as laid out (not its parent's, which includes padding: Carbon review)
GV.cssW = el => Math.max(280, Math.round(el.getBoundingClientRect().width || el.parentElement.clientWidth));
// tooltip placement kept inside the window; hidden on touch and scroll
GV.place = (tip, e) => { tip.style.display = "block"; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 14) + "px"; tip.style.top = Math.min(innerHeight - tip.offsetHeight - 8, e.clientY + 14) + "px"; };
addEventListener("touchstart", () => { const t = document.getElementById("tip"); if (t) t.style.display = "none"; }, { passive: true });
addEventListener("scroll", () => { const t = document.getElementById("tip"); if (t) t.style.display = "none"; }, { passive: true });
GV.fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60), x = Math.floor(s % 60); return m + ":" + String(x).padStart(2, "0"); };

// ---------- player: one <audio>, a play button, ?t= deep link (audio time), space to play ----------
// pre: seconds of prelude before data time 0; GV.now() and GV.seek() work in data time, GV.audioT() in audio time
GV.player = (src, onSeek, pre = 0, durFallback = 785) => {
  const a = new Audio(); a.preload = "metadata"; a.src = src;
  const btn = GV.$("play"), tl = GV.$("clock");
  // a seek before the audio has metadata (a phone before the first tap) is held as pendingT and applied once metadata arrives (Carbon review)
  let pendingT = null;
  a.addEventListener("loadedmetadata", () => { if (pendingT !== null) { a.currentTime = pendingT; pendingT = null; onSeek && onSeek(); } });
  GV.audioT = () => pendingT !== null ? pendingT : a.currentTime;
  GV.now = () => GV.audioT() - pre;
  GV.seek = t => { t = Math.max(0, t + pre); if (a.readyState >= 1) { a.currentTime = t; pendingT = null; } else pendingT = t; onSeek && onSeek(); };
  const t0 = parseFloat(new URLSearchParams(location.search).get("t")); if (isFinite(t0)) queueMicrotask(() => GV.seek(t0 - pre));   // after the page has set up its draw state
  a.onerror = () => { const e = document.getElementById("err"); if (e) e.textContent = "The audio could not be loaded."; };
  btn.onclick = () => { if (a.paused) a.play().catch(err => { const e = document.getElementById("err"); if (e) e.textContent = "Playback was blocked: " + err.message; }); else a.pause(); };
  a.onplay = () => { btn.textContent = "Pause"; };   // the label alone carries the state (no aria-pressed, so it is not announced twice)
  a.onpause = () => { btn.textContent = "Play"; };
  addEventListener("keydown", e => { if (e.code === "Space" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|BUTTON|SELECT|TEXTAREA|SUMMARY|A)$/.test(document.activeElement.tagName)) { e.preventDefault(); btn.click(); } });
  let lastSec = -1;
  GV.tick = () => { const at = GV.audioT(), s = Math.floor(at); if (s === lastSec) return; lastSec = s; tl.textContent = GV.fmt(at) + " / " + GV.fmt(isFinite(a.duration) && a.duration > 0 ? a.duration : durFallback); };
  return a;
};

// ---------- canvas helper: crisp at the device pixel ratio ----------
GV.hidpi = (cv, w, h) => { const r = window.devicePixelRatio || 1; cv.width = Math.round(w * r); cv.height = Math.round(h * r); cv.style.aspectRatio = w + " / " + h;
  const g = cv.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0); return g; };

// ---------- the polar map: NSIDC polar stereographic grid, the Wheel's crop ----------
// NSIDC polar stereographic north grid (EPSG:3411; 304 x 448 cells of 25 km, true scale at 70 N; Sea Ice Index user guide),
// cropped as the published Wheel page crops it: a 240-cell square from column 34, row 114, drawn 760 px across, pole at cell (154, 234)
GV.MAP = { S: 760, SZ: 240, C0: 34, R0: 114, W120: 120 };
const R_E = 6378137, K0 = (1 + Math.sin(70 * Math.PI / 180)) / 2, X0 = -3850000, Y0 = 5850000, CELL = 25000;
GV.lonLatToCell = (lon, lat) => { const rho = 2 * R_E * K0 * Math.tan(Math.PI / 4 - lat * Math.PI / 360), a = (lon + 45) * Math.PI / 180;
  return [(rho * Math.sin(a) - X0) / CELL, (Y0 + rho * Math.cos(a)) / CELL]; };
GV.cellToScreen = (c, r) => { const { S, SZ } = GV.MAP, sc = S / SZ; return [S / 2 + (c - 154) * sc, S / 2 + (r - 234) * sc]; };
GV.lonLatToScreen = (lon, lat) => GV.cellToScreen(...GV.lonLatToCell(lon, lat));
// base map from the Wheel's terrain image (R hillshade, G depth, B height; 4 px per grid cell), muted so the ice and drummers lead
GV.buildBase = (img, glac) => {   /* glac: optional permanent-ice mask on the terrain grid (Natural Earth glaciated areas), drawn as fixed land ice */
  const { S, SZ } = GV.MAP, sc = S / SZ, tc = document.createElement("canvas"); tc.width = img.width; tc.height = img.height;
  const tg = tc.getContext("2d"); tg.drawImage(img, 0, 0); const T = tg.getImageData(0, 0, img.width, img.height).data, tw = img.width, th = img.height;
  let G = null; if (glac) { tg.clearRect(0, 0, tw, th); tg.drawImage(glac, 0, 0, tw, th); G = tg.getImageData(0, 0, tw, th).data; }
  const cv = document.createElement("canvas"); cv.width = cv.height = S; const g = cv.getContext("2d"), im = g.createImageData(S, S), d = im.data;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = (y * S + x) * 4, c = 154 + (x + .5 - S / 2) / sc, r = 234 + (y + .5 - S / 2) / sc;
    if (Math.hypot(x + .5 - S / 2, y + .5 - S / 2) > S / 2 - 1 || !(c >= 0 && c < 304 && r >= 0 && r < 448)) continue;
    const k = (Math.min(th - 1, Math.floor(r * 4)) * tw + Math.min(tw - 1, Math.floor(c * 4))) * 4, hs = 0.6 + 0.8 * T[k] / 255, dep = T[k + 1], hgt = T[k + 2];
    let col;
    if (G && G[k] > 127) { const v = Math.min(160, (84 + 28 * hgt / 255) * hs); col = [v * 0.96, v, v * 1.04]; }
    else if (hgt > 0) { const v = 46 + 40 * hgt / 255; col = [v * hs, v * hs * 1.02, v * hs * 0.96]; }
    else { const u = dep / 255; col = [(30 - 18 * u) * hs, (60 - 34 * u) * hs, (80 - 40 * u) * hs]; }
    d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
  }
  g.putImageData(im, 0, 0); return cv;
};
GV.ICE_TH = [15, 50, 80, 95];
GV.ICE_COLS = ["rgba(170,200,225,.16)", "rgba(190,215,238,.20)", "rgba(215,232,247,.24)", "rgba(240,247,255,.30)"];   // softer than the Wheel, so the drummers read on top
const ICEV = new Float64Array(GV.MAP.W120 * GV.MAP.W120), ICEC = d3.contours().size([GV.MAP.W120, GV.MAP.W120]).smooth(true).thresholds([15, 50, 80, 95]);
GV.drawIce = (g, ICE, f) => {
  const { W120, C0, R0 } = GV.MAP, v = ICEV, b = ICE.subarray(f * W120 * W120, (f + 1) * W120 * W120);
  for (let i = 0; i < v.length; i++) v[i] = b[i] === 255 ? 0 : b[i] * 5;
  const tr = d3.geoTransform({ point(x, y) { const p = GV.cellToScreen(C0 + x * 2, R0 + y * 2); this.stream.point(p[0], p[1]); } }), path = d3.geoPath(tr, g);
  ICEC(v).forEach((c, i) => { g.beginPath(); path(c); g.fillStyle = GV.ICE_COLS[i]; g.fill(); });
};
// JSON export of page state (the house rule for interactive pages)
GV.exportState = obj => { const b = new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" }), a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = obj.page + "-state-" + Math.round(obj.audio_t ?? obj.t) + "s.json";   /* audio time, as the clock shows it (Neon A13) */ a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
