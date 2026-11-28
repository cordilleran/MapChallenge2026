// Day 28 · Superior Feeling: data, drawing, touch, keyboard, readout, HUD, places, walks, days, mixer, bookmarks.
"use strict";
import { Engine, VOICES, SNOWFALL, WINDS, REGION_ORDER, noteName, regionNote } from "./engine.js";

const qs = new URLSearchParams(location.search);
const DEBUG = qs.has("debug");
const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const store = { get(k, d) { try { const v = localStorage.getItem(`superiorFeeling.${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`superiorFeeling.${k}`, JSON.stringify(v)); } catch { /* private mode: settings last the visit */ } } };

const RIVER_NAMES = { 1: "Nipigon", 2: "St. Louis", 3: "Kaministiquia", 4: "Michipicoten", 5: "Pic", 6: "White", 7: "Ontonagon",
  8: "Montreal", 9: "Black Sturgeon", 10: "Bad", 11: "Tahquamenon", 12: "Goulais", 13: "Sturgeon", 14: "Pigeon" };
const DAY_S = 3;           // seconds a day while the days play

// ---------- data
async function gz(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const raw = new Uint8Array(await r.arrayBuffer());
  // a server may already have undone the gzip (Content-Encoding); only decompress what still starts with 1f 8b
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const ds = new DecompressionStream("gzip");
  return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(ds)).arrayBuffer());
}
const J = async (u) => (await fetch(u)).json();

const S = { meta: null, relief: null, day: 0, lakeDays: new Map(), lakeStatic: null, land: null, sky: null, river: null,
  rivers: null, outline: null, places: null, view: { k: 1, x: 0, y: 0 }, cursor: null, moving: 0, restSince: 0, pointerTime: 0,
  regionIce: new Map(), bookmarks: [] };

function lakeAt(arr, plane, i, j) { const m = S.meta.lake; return arr[plane * m.ny * m.nx + i * m.nx + j]; }

// ---------- projection: image pixels from lon/lat
const P = { W: 0, S: 0, E: 0, N: 0, w: 0, h: 0 };
const px = (lon, lat) => [((lon - P.W) / (P.E - P.W)) * P.w, ((P.N - lat) / (P.N - P.S)) * P.h];
const ll = (x, y) => [P.W + (x / P.w) * (P.E - P.W), P.N - (y / P.h) * (P.N - P.S)];

// ---------- sampling (footprint: centre plus six points on a ring about 3 mm of screen across, O10)
function sampleLake(lon, lat) {
  const m = S.meta.lake, arr = S.lakeDays.get(S.day);
  const i = Math.round((lat - m.lat0) / m.dlat), j = Math.round((lon - m.lon0) / m.dlon);
  if (!arr || i < 0 || j < 0 || i >= m.ny || j >= m.nx) return null;
  const ice = lakeAt(arr, 0, i, j);
  if (ice === 255) return null;
  const st = S.lakeStatic, n = m.ny * m.nx;
  return { ice, crackle: lakeAt(arr, 1, i, j), shear: lakeAt(arr, 2, i, j), sst: lakeAt(arr, 3, i, j) * 0.02,
    depth: st[i * m.nx + j] * 2, region: st[n + i * m.nx + j] };
}
function bil(grid, data, plane, lon, lat) {
  const fi = (lat - grid.lat0) / grid.dlat, fj = (lon - grid.lon0) / grid.dlon;
  const i0 = Math.max(0, Math.min(grid.ny - 2, Math.floor(fi))), j0 = Math.max(0, Math.min(grid.nx - 2, Math.floor(fj)));
  const di = Math.min(1, Math.max(0, fi - i0)), dj = Math.min(1, Math.max(0, fj - j0));
  const np = grid.planes.length, base = S.day * np * grid.ny * grid.nx + plane * grid.ny * grid.nx;
  const v = (i, j) => data[base + i * grid.nx + j];
  return (v(i0, j0) * (1 - di) * (1 - dj) + v(i0 + 1, j0) * di * (1 - dj) + v(i0, j0 + 1) * (1 - di) * dj + v(i0 + 1, j0 + 1) * di * dj);
}
function sampleRiver(lon, lat) {
  const r = S.meta.river; const i = Math.round((r.north - lat) / r.res), j = Math.round((lon - r.west) / r.res);
  if (i < 0 || j < 0 || i >= r.ny || j >= r.nx) return null;
  const n = r.ny * r.nx, k = i * r.nx + j;
  const dist = S.river[k];
  return { inBasinLand: dist !== 255, distKm: dist * 0.1, upland: S.river[n + k] / 254, system: S.river[2 * n + k] + 256 * S.river[3 * n + k], shoreKm: S.river[4 * n + k] };
}
function riverFlow(system, day = S.day) {
  const rs = S.meta.river.systems; const key = String(system);
  const g = rs.gauged[key] || rs.gauged[String(rs.borrow[key])];
  if (!g) return null;
  const q = g.q[day], q7 = day >= 7 ? g.q[day - 7] : null;   // the data start on 1 March: no week-before reading until 8 March
  if (q == null) return null;
  const flags = g.flags[day] || "";
  return { q, change: q7 > 0 ? q / q7 - 1 : null, gauge: g.name, borrowed: !rs.gauged[key], provisional: /P|Provisional/.test(flags),
    ice: /Ice|\be\b|B/.test(flags) };
}
// the day's mean ice per region, for the place buttons
function regionIce(day) {
  if (S.regionIce.has(day)) return S.regionIce.get(day);
  const arr = S.lakeDays.get(day); if (!arr) return null;
  const m = S.meta.lake, n = m.ny * m.nx, nr = S.meta.regions.length, sum = new Float64Array(nr + 1), cnt = new Float64Array(nr + 1);
  for (let k = 0; k < n; k++) { const v = arr[k], r = S.lakeStatic[n + k]; if (v === 255 || !r) continue; sum[r] += v; cnt[r]++; }
  const out = S.meta.regions.map((_, r) => (cnt[r + 1] ? sum[r + 1] / cnt[r + 1] : 0));
  S.regionIce.set(day, out); return out;
}

function sample(lon, lat) {
  const view = S.view.k;
  const r = 7 / (canvasScale() * view);                       // image px for about 3 mm (7 css px) on screen
  const pts = [[0, 0]].concat([0, 1, 2, 3, 4, 5].map((a) => [Math.cos(a * Math.PI / 3) * r, Math.sin(a * Math.PI / 3) * r]));
  const [cx, cy] = px(lon, lat);
  let lakeN = 0, landN = 0; const acc = { ice: 0, crackle: 0, shear: 0, sst: 0, depth: 0 }; const regW = new Map();
  let iceMin = 100, iceMax = 0;
  for (const [dx, dy] of pts) {
    const [lo, la] = ll(cx + dx, cy + dy);
    const L = sampleLake(lo, la);
    if (L) { lakeN++; for (const k in acc) acc[k] += L[k]; regW.set(L.region, (regW.get(L.region) || 0) + 1); iceMin = Math.min(iceMin, L.ice); iceMax = Math.max(iceMax, L.ice); continue; }
    const R = sampleRiver(lo, la); if (R && R.inBasinLand) landN++;
  }
  let lake = lakeN / pts.length; const land = landN / pts.length;
  const Rc = sampleRiver(lon, lat);
  if (lake < 0.5 && lakeN && !(Rc && Rc.inBasinLand)) lake = 0.5;   // the shore: the centre is not basin land, so read it as the lake
  const outside = lake + land < 0.5;
  for (const k in acc) acc[k] = lakeN ? acc[k] / lakeN : 0;
  const regions = [...regW.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id, w]) => ({ name: S.meta.regions[id - 1], w: w / lakeN }));
  const Lm = S.meta.land, Sm = S.meta.sky;
  const swe = bil(Lm, S.land, 0, lon, lat) * 2, sweChange = bil(Lm, S.land, 1, lon, lat) - 128;
  const snowCover = bil(Lm, S.land, 2, lon, lat), t2m = bil(Lm, S.land, 4, lon, lat) * 0.5 - 40;
  const wind = bil(Sm, S.sky, 0, lon, lat) * 0.1, gust = bil(Sm, S.sky, 1, lon, lat) * 0.2;
  const precip = bil(Sm, S.sky, 2, lon, lat) * 0.5, snowfall = bil(Sm, S.sky, 3, lon, lat) * 0.5;
  const R = sampleRiver(lon, lat);
  let river = null, flow = null;
  if (R && R.inBasinLand) {
    flow = riverFlow(R.system);
    river = { prox: Math.exp(-R.distKm / (0.8 + 2.5 * R.upland)), size: R.upland, change: flow && flow.change != null ? flow.change * 2 : 0, ice: flow ? flow.ice : false };
  }
  return { lon, lat, lake, land, outside, ...acc, edge: iceMax - iceMin > 40 ? 1 : 0, regions, swe, sweChange, snowCover, t2m,
    wind, gust, precip, snowfall, river, flow, riverInfo: R, shoreKm: R ? R.shoreKm : 0, pointerTime: S.pointerTime };
}

// ---------- words for the readout (spoken at rest, O11)
const fmt = (v, d = 0) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString("en-CA");
const unit = (v, one, many, d = 0) => `${fmt(v, d)} ${Number(fmt(v, d)) === 1 ? one : many}`;
const titleCase = (t) => t.toLowerCase().replace(/(^|[\s(\-\/])([a-z])/g, (m) => m.toUpperCase()).replace(/\b(At|Near|Below|Above|Nr|No)\b/g, (m) => m.toLowerCase()).replace(/, (Mn|Mi|Wi)$/, (m) => m.toUpperCase());
const dayText = (d = S.day, o = { day: "numeric", month: "long" }) => new Date(S.meta.dates[d] + "T12:00").toLocaleDateString("en-CA", o);
const spoken = (n) => n.replace("♯", " sharp ");
const precipWord = (s) => (s.snowfall >= s.precip * 0.6 ? "snow" : s.snowfall > 0.5 ? "rain and snow" : "rain");
function placeName(s) {
  if (s.lake >= 0.5) return s.regions[0] ? s.regions[0].name : "Lake Superior";
  if (s.outside) return "Outside the basin";
  const n = RIVER_NAMES[s.riverInfo.system]; return n ? `${n} River basin` : "Lake Superior basin";
}
function cueWords() {
  const c = eng.cue(); if (!eng.on) return "";
  const note = c.note ? `the ice sings ${spoken(noteName(c.note))}, ` : "";
  return ` Sound: ${note}${c.voices.join(", ")}.`;
}
function describe(s) {
  const sky = `Wind ${unit(s.wind, "metre", "metres")} a second, gusting ${fmt(s.gust)}` + (s.precip >= 1 ? `; ${precipWord(s)}, ${unit(s.precip, "millimetre", "millimetres")} of water that day` : "") + ".";
  let txt;
  if (s.lake >= 0.5) {
    let ice = s.ice < 3 ? "open water" : `ice ${fmt(s.ice)} per cent`;
    if (s.crackle >= 5) ice += `, breaking: ${fmt(s.crackle)} points lost in three days`;
    else if (s.shear >= 5) ice += ", drifting";
    txt = `${dayText()}. ${placeName(s)}. ${ice[0].toUpperCase() + ice.slice(1)}. Water ${unit(s.sst, "degree", "degrees", 1)}, ${unit(s.depth, "metre", "metres")} deep. ${sky}`;
  } else if (s.outside) txt = `${dayText()}. Outside the Lake Superior basin. ${sky}`;
  else {
    const R = s.riverInfo, name = RIVER_NAMES[R.system];
    let riv = name ? `${name} River basin, ${fmt(R.distKm, 1)} kilometres from a channel` : `${fmt(R.distKm, 1)} kilometres from a channel`;
    if (s.flow) {
      const c = s.flow.change, dir = c == null ? "gauged, with no reading for the week before in this record" : Math.abs(c) < 0.08 ? "steady" : c > 0 ? `rising, ${fmt(c * 100)} per cent above last week` : `falling, ${fmt(-c * 100)} per cent below last week`;
      riv += `; the river is ${dir} (gauge${s.flow.borrowed ? " on the nearest gauged river" : ""}: ${titleCase(s.flow.gauge)}${s.flow.provisional ? ", provisional" : ""}${s.flow.ice ? ", ice-affected" : ""})`;
    }
    const snow = s.swe < 5 ? "Little snow on the ground" : `Snow water ${fmt(s.swe)} millimetres` + (s.sweChange <= -3 ? `, thinning ${fmt(-s.sweChange)} in three days` : s.sweChange >= 3 ? `, growing ${fmt(s.sweChange)} in three days` : "");
    txt = `${dayText()}. Land, ${fmt(R.shoreKm)} kilometres from the lake. ${riv}. ${snow}. ${sky}`;
  }
  return txt + cueWords();
}

// ---------- the HUD: a small dashboard at the cursor (the readout carries the same for a screen reader)
function chip(label, value, bar) {
  const b = bar == null ? "" : `<span class="hbar" aria-hidden="true"><i style="width:${Math.round(100 * Math.max(0, Math.min(1, bar)))}%"></i></span>`;
  return `<span class="chip"><span class="k">${label}</span><span class="v">${value}</span>${b}</span>`;
}
function hud(s) {
  const el = $("hud"); if (!s) { el.hidden = true; return; }
  const rows = [];
  if (s.lake >= 0.5) {
    rows.push(chip("ice", `${fmt(s.ice)} %`, s.ice / 100));
    if (s.crackle >= 5) rows.push(chip("breaking", `−${fmt(s.crackle)} pts`, s.crackle / 40));
    else if (s.shear >= 5) rows.push(chip("drift", "shear", s.shear / 40));
    rows.push(chip("water", `${fmt(s.sst, 1)} °C`), chip("depth", `${fmt(s.depth)} m`, s.depth / 400));
  } else if (!s.outside) {
    rows.push(chip("snow w.e.", `${fmt(s.swe)} mm`, s.swe / 250));
    if (Math.abs(s.sweChange) >= 3) rows.push(chip("3 days", `${s.sweChange > 0 ? "+" : "−"}${fmt(Math.abs(s.sweChange))} mm`));
    if (s.flow && s.flow.change != null) rows.push(chip("river", s.flow.change >= 0.08 ? `↑ ${fmt(s.flow.change * 100)} %` : s.flow.change <= -0.08 ? `↓ ${fmt(-s.flow.change * 100)} %` : "steady"));
  }
  rows.push(chip("wind", `${fmt(s.wind)} m/s`, s.wind / 14), chip("gust", `${fmt(s.gust)}`));
  if (s.precip >= 1) rows.push(chip(precipWord(s), `${fmt(s.precip)} mm`));
  const c = eng.cue();
  const music = eng.on ? `<p class="hmusic"><span class="note">♪ ${c.note ? noteName(c.note) + " ice" : "D"}</span> ${c.voices.map((v) => `<span class="voice">${v}</span>`).join("")}</p>`
    : `<p class="hmusic off">Sound off</p>`;
  el.innerHTML = `<p class="hplace"><b>${placeName(s)}</b> <span>${dayText(S.day, { weekday: "short", day: "numeric", month: "short" })}</span></p><p class="hrow">${rows.join("")}</p>${music}`;
  el.hidden = false;
}

// ---------- drawing
const cv = $("map"), cx2 = cv.getContext("2d");
let layer = document.createElement("canvas"), layerPrev = null, fadeT0 = 0;
const FADE_MS = reduceMotion ? 0 : 700;
// contain: the whole map in any frame shape; in full screen on a wide screen, beside the open panel
// (on a phone, above the open panel)
const panelOpen = () => document.body.classList.contains("fs") && !document.body.classList.contains("panel-closed");
const insetR = () => panelOpen() && innerWidth > 700 ? $("panel").offsetWidth + 70 : 0;
const insetB = () => panelOpen() && innerWidth <= 700 ? $("panel").offsetHeight : 0;
const canvasScale = () => Math.min((cv.clientWidth - insetR()) / P.w, (cv.clientHeight - insetB()) / P.h);

function drawLayer(fade = false) {
  if (fade && FADE_MS && layer.width) { layerPrev = layer; layer = document.createElement("canvas"); fadeT0 = performance.now(); }
  layer.width = P.w; layer.height = P.h;
  const g = layer.getContext("2d");
  g.drawImage(S.relief, 0, 0, P.w, P.h);
  const clipRings = (rings) => { g.beginPath(); for (const r of rings) { for (let k = 0; k < r.length; k += 2) { const [x, y] = px(r[k], r[k + 1]); k ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); } };
  // snow on the land: winter white, by cover and snow water (no new hues)
  const Lm = S.meta.land, lc = document.createElement("canvas"); lc.width = Lm.nx; lc.height = Lm.ny;
  const lg = lc.getContext("2d"), im = lg.createImageData(Lm.nx, Lm.ny), np = Lm.planes.length, n = Lm.nx * Lm.ny;
  for (let k = 0; k < n; k++) {
    const swe = S.land[S.day * np * n + k] * 2, cover = S.land[S.day * np * n + 2 * n + k];
    im.data[4 * k] = 238; im.data[4 * k + 1] = 243; im.data[4 * k + 2] = 246;
    im.data[4 * k + 3] = Math.round(255 * 0.9 * (cover / 100) * Math.min(1, swe / 120));
  }
  lg.putImageData(im, 0, 0);
  const [lx0, ly0] = px(Lm.lon0 - Lm.dlon / 2, Lm.lat0 - Lm.dlat / 2), [lx1, ly1] = px(Lm.lon0 + (Lm.nx - 0.5) * Lm.dlon, Lm.lat0 + (Lm.ny - 0.5) * Lm.dlat);
  g.save(); clipRings(S.outline.basin); g.clip(); g.imageSmoothingEnabled = true; g.globalCompositeOperation = "soft-light";
  g.drawImage(lc, lx0, ly0, lx1 - lx0, ly1 - ly0); g.globalCompositeOperation = "source-over"; g.restore();
  // rivers are drawn in draw(), at a width that holds on screen as you zoom
  S.riverStyle = S.rivers.map(([sys, u]) => { const f = riverFlow(sys); const ch = f && f.change != null ? Math.max(-0.5, Math.min(0.8, f.change)) : 0;
    const t = Math.max(0, (u - 0.55) / 0.45);   // 0 at 300 km2, 1 at 30,000 km2
    return [`rgba(36,50,60,${Math.min(0.92, 0.58 + 0.34 * t + 0.2 * ch)})`, (0.7 + 1.5 * t * t) * (1 + 0.6 * Math.max(0, ch))]; });
  // ice: the day's GLSEA field as a winter-white veil on the lake
  const m = S.meta.lake, arr = S.lakeDays.get(S.day), ic = document.createElement("canvas"); ic.width = m.nx; ic.height = m.ny;
  const ig = ic.getContext("2d"), ii = ig.createImageData(m.nx, m.ny);
  for (let i = 0; i < m.ny; i++) for (let j = 0; j < m.nx; j++) {
    const v = arr[i * m.nx + j], k = (m.ny - 1 - i) * m.nx + j;
    ii.data[4 * k] = 238; ii.data[4 * k + 1] = 243; ii.data[4 * k + 2] = 246; ii.data[4 * k + 3] = v === 255 ? 0 : Math.round(255 * 0.92 * Math.pow(v / 100, 0.8));
  }
  ig.putImageData(ii, 0, 0);
  const [ix0, iy0] = px(m.lon0 - m.dlon / 2, m.lat0 + (m.ny - 0.5) * m.dlat), [ix1, iy1] = px(m.lon0 + (m.nx - 0.5) * m.dlon, m.lat0 - m.dlat / 2);
  // clipped to the fine shoreline (the NCEI 3" lake of the relief), not the 1.4 km GLSEA outline
  const iv = S.iceCanvas || (S.iceCanvas = document.createElement("canvas")); iv.width = P.w; iv.height = P.h;   // width reset clears it
  S.lakeRect = [ix0, iy0, ix1 - ix0, iy1 - iy0];
  const ivg = iv.getContext("2d"); ivg.imageSmoothingEnabled = true; ivg.drawImage(ic, ix0, iy0, ix1 - ix0, iy1 - iy0);
  ivg.globalCompositeOperation = "destination-in"; ivg.drawImage(S.lakeMask, 0, 0, P.w, P.h);
  g.drawImage(iv, 0, 0);
  // watershed line and diversions
  g.strokeStyle = "rgba(40,48,54,0.7)"; g.lineWidth = 1.4; g.setLineDash([]); clipRings(S.outline.basin); g.stroke();
  g.setLineDash([6, 5]); g.lineWidth = 1.2;
  for (const d of S.outline.diversions) { g.beginPath(); for (let k = 0; k < d.line.length; k += 2) { const [x, y] = px(d.line[k], d.line[k + 1]); k ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
  g.setLineDash([]);
  if (layerPrev) kick();
}

// one animation loop while anything fades (the day crossfade, the finger's wake), idle otherwise
let animRAF = 0;
function kick() { if (!animRAF) animRAF = requestAnimationFrame(frame); }
function frame() { animRAF = 0; const busy = draw(); if (busy) kick(); }

const wake = [];
const WAKE_MS = reduceMotion ? 900 : 2500;
let wakeTimer = 0;
function draw() {
  if (!layer.width || !S.rivers || !S.riverStyle) return false;   // nothing to draw before the data arrive (a resize can come first)
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const k = canvasScale() * S.view.k * dpr, now = performance.now();
  let busy = false;
  cx2.setTransform(1, 0, 0, 1, 0, 0); cx2.fillStyle = "#d9dcdd"; cx2.fillRect(0, 0, cv.width, cv.height);
  cx2.setTransform(k, 0, 0, k, S.view.x * dpr, S.view.y * dpr);
  cx2.imageSmoothingEnabled = true;
  if (layerPrev) {
    const a = Math.min(1, (now - fadeT0) / FADE_MS);
    cx2.drawImage(layerPrev, 0, 0); cx2.globalAlpha = a; cx2.drawImage(layer, 0, 0); cx2.globalAlpha = 1;
    if (a >= 1) layerPrev = null; else busy = true;
  } else cx2.drawImage(layer, 0, 0);
  cx2.lineCap = "round"; cx2.lineJoin = "round";
  const zw = (0.8 + 0.12 * Math.min(S.view.k, 6)) * dpr / k;      // line widths in screen pixels, a touch heavier when zoomed in
  S.rivers.forEach(([, , c], n) => { const [col, w] = S.riverStyle[n]; cx2.strokeStyle = col; cx2.lineWidth = w * zw;
    cx2.beginPath(); for (let q = 0; q < c.length; q += 2) { const [x, y] = px(c[q], c[q + 1]); q ? cx2.lineTo(x, y) : cx2.moveTo(x, y); } cx2.stroke(); });
  // the place under a hovered or focused place button: its lake region shaded, or its river system drawn dark
  if (S.hl && S.hl.kind === "lake" && S.lakeRect) cx2.drawImage(regionMask(S.hl.ref), 0, 0);
  if (S.hl && S.hl.kind === "river") S.rivers.forEach(([sys, , c], n) => { if (sys !== S.hl.ref) return;
    cx2.strokeStyle = "#16222a"; cx2.lineWidth = (S.riverStyle[n][1] * 1.6 + 1.2) * zw;
    cx2.beginPath(); for (let q = 0; q < c.length; q += 2) { const [x, y] = px(c[q], c[q + 1]); q ? cx2.lineTo(x, y) : cx2.moveTo(x, y); } cx2.stroke(); });
  // bookmarks: small open diamonds
  cx2.setTransform(1, 0, 0, 1, 0, 0);
  drawScale(dpr, k);
  for (const b of S.bookmarks) {
    const [x, y] = px(b.lon, b.lat), bx = x * k + S.view.x * dpr, by = y * k + S.view.y * dpr, r = 5 * dpr;
    cx2.strokeStyle = "#16222a"; cx2.lineWidth = 1.5 * dpr; cx2.fillStyle = "rgba(238,243,246,0.9)";
    cx2.beginPath(); cx2.moveTo(bx, by - r); cx2.lineTo(bx + r, by); cx2.lineTo(bx, by + r); cx2.lineTo(bx - r, by); cx2.closePath(); cx2.fill(); cx2.stroke();
  }
  if (S.cursor) {
    const [x, y] = px(S.cursor[0], S.cursor[1]);
    const sx = x * k + S.view.x * dpr, sy = y * k + S.view.y * dpr;
    // the wake: the path the finger took, fading (with reduced motion: shorter, and drawn only as the finger moves)
    while (wake.length && now - wake[0][2] > WAKE_MS) wake.shift();
    for (const [wx, wy, t] of wake) { cx2.fillStyle = `rgba(20,30,38,${0.2 * (1 - (now - t) / WAKE_MS)})`; cx2.beginPath(); cx2.arc(wx, wy, 2.2 * dpr, 0, 7); cx2.fill(); }
    if (wake.length && !reduceMotion) busy = true;
    else if (wake.length && !wakeTimer) wakeTimer = setTimeout(() => { wakeTimer = 0; kick(); }, WAKE_MS);   // reduced motion: clear it once, no fade
    // the cursor is the sampled point; with a finger it sits 46 px above the touch, and a line runs down to the finger
    const lift = S.touching ? 46 * dpr : 0;
    cx2.strokeStyle = "#16222a"; cx2.lineWidth = 2 * dpr; cx2.beginPath(); cx2.arc(sx, sy, 9 * dpr, 0, 7); cx2.stroke();
    cx2.strokeStyle = "#eef3f6"; cx2.lineWidth = 1 * dpr; cx2.beginPath(); cx2.arc(sx, sy, 11 * dpr, 0, 7); cx2.stroke();
    if (lift) { cx2.strokeStyle = "rgba(22,34,42,0.5)"; cx2.beginPath(); cx2.moveTo(sx, sy + 9 * dpr); cx2.lineTo(sx, sy + lift - 6 * dpr); cx2.stroke(); }
  }
  return busy;
}
// a scale bar and a north arrow, bottom left. The frame is equirectangular: meridians are vertical (north is up everywhere),
// and distance is true north-south and along 48.2 N, where the map's x scale was set (relief.json "cos")
function drawScale(dpr, k) {
  const u = dpr * Math.max(0.75, Math.min(1, cv.clientWidth / 900));   // smaller on a small map
  const [, ya] = px(-88, 47), [, yb] = px(-88, 48), devPerDeg = Math.abs(yb - ya) * k, kmPerDev = 110.54 / devPerDeg;
  const nice = [5, 10, 20, 25, 50, 100, 150, 200, 300];
  let km = nice[0]; for (const v of nice) if (v / kmPerDev <= 110 * u) km = v;
  const len = km / kmPerDev, x0 = 12 * u, y0 = cv.height - insetB() * dpr - 24 * u;   // above the phone panel in full screen
  const font = (sz) => `${sz * u}px ${S.mono || (S.mono = getComputedStyle(document.body).getPropertyValue("--mono").trim() || "monospace")}`;
  cx2.fillStyle = "rgba(238,243,246,0.82)"; cx2.fillRect(x0 - 6 * u, y0 - 52 * u, Math.max(len, 78 * u) + 12 * u, 70 * u);
  cx2.fillStyle = "#16222a"; cx2.fillRect(x0, y0, len / 2, 4 * u); cx2.strokeStyle = "#16222a"; cx2.lineWidth = u; cx2.strokeRect(x0, y0, len, 4 * u);
  cx2.textAlign = "left"; cx2.textBaseline = "alphabetic";
  cx2.font = font(11); cx2.fillText(`${km} km`, x0 + 26 * u, y0 - 6 * u);
  cx2.fillStyle = "#4c5a61"; cx2.font = font(9.5); cx2.fillText("true at 48° N", x0, y0 + 14 * u);
  // north arrow: meridians are vertical in this frame, so north is straight up everywhere
  const ax = x0 + 8 * u, ay = y0 - 8 * u, h = 34 * u, w = 5 * u;
  cx2.fillStyle = "#16222a"; cx2.beginPath(); cx2.moveTo(ax, ay - h); cx2.lineTo(ax + w, ay); cx2.lineTo(ax, ay - 6 * u); cx2.closePath(); cx2.fill();
  cx2.fillStyle = "#eef3f6"; cx2.strokeStyle = "#16222a"; cx2.beginPath(); cx2.moveTo(ax, ay - h); cx2.lineTo(ax - w, ay); cx2.lineTo(ax, ay - 6 * u); cx2.closePath(); cx2.fill(); cx2.stroke();
  cx2.fillStyle = "#16222a"; cx2.font = font(11); cx2.fillText("N", ax + 8 * u, ay - h + 10 * u);
}
// one lake region as a soft dark veil on the lake grid (for the place highlight)
const regionMasks = new Map();
function regionMask(r) {
  if (regionMasks.has(r)) return regionMasks.get(r);
  const m = S.meta.lake, n = m.ny * m.nx, c = document.createElement("canvas"); c.width = m.nx; c.height = m.ny;
  const g = c.getContext("2d"), im = g.createImageData(m.nx, m.ny);
  for (let i = 0; i < m.ny; i++) for (let j = 0; j < m.nx; j++) if (S.lakeStatic[n + i * m.nx + j] === r + 1) {
    const k = (m.ny - 1 - i) * m.nx + j; im.data[4 * k] = 22; im.data[4 * k + 1] = 34; im.data[4 * k + 2] = 42; im.data[4 * k + 3] = 80; }
  g.putImageData(im, 0, 0);
  // at the picture's size, clipped to the fine shoreline like the ice; only the last two are kept (each is the size of the picture)
  const big = document.createElement("canvas"); big.width = P.w; big.height = P.h; const bg = big.getContext("2d");
  bg.imageSmoothingEnabled = true; bg.drawImage(c, ...S.lakeRect); bg.globalCompositeOperation = "destination-in"; bg.drawImage(S.lakeMask, 0, 0, P.w, P.h);
  regionMasks.set(r, big); if (regionMasks.size > 2) regionMasks.delete(regionMasks.keys().next().value); return big;
}
function addWake() {
  if (!S.cursor) return;
  const dpr = devicePixelRatio || 1, k = canvasScale() * S.view.k * dpr, [x, y] = px(...S.cursor);
  wake.push([x * k + S.view.x * dpr, y * k + S.view.y * dpr, performance.now()]);
}

// ---------- sound and words at the cursor
const settings = store.get("settings", {});
const eng = new Engine({ snowfall: qs.get("snowfall") || settings.snowfall, wind: settings.wind, speaker: settings.speaker, levels: settings.levels });
let lastSample = null, readTimer = 0;
function touchAt(lon, lat, from = "pointer") {
  S.cursor = [lon, lat]; S.restSince = performance.now(); S.lifted = false;
  // the place the cursor last rested on (0.4 s): the bookmark button uses it, so a hovering mouse that leaves the map for the button does not bookmark the edge
  clearTimeout(S.restT); S.restT = setTimeout(() => { S.restPt = [lon, lat]; }, 400);
  const s = sample(lon, lat); lastSample = s;
  eng.update(s, 0);
  hud(s);
  clearTimeout(readTimer);
  if (from !== "quiet") readTimer = setTimeout(() => { $("readout").textContent = from === "play" ? `${dayText()}: ${short(s)}.` : describe(s); }, from === "key" ? 250 : from === "play" ? 400 : 700);
  addWake(); kick();
}
function short(s) {
  if (s.lake >= 0.5) return `${placeName(s)}, ice ${fmt(s.ice)} per cent` + (s.crackle >= 5 ? ", breaking" : s.shear >= 5 ? ", drifting" : "");
  if (s.outside) return "outside the basin";
  return `${placeName(s)}, snow water ${fmt(s.swe)} millimetres` + (s.flow && s.flow.change != null ? `, river ${s.flow.change >= 0.08 ? "rising" : s.flow.change <= -0.08 ? "falling" : "steady"}` : "");
}
setInterval(() => {   // rest: after about four seconds still, local seats ease back (relief)
  if (!lastSample || !eng.on || S.lifted) return;
  const still = (performance.now() - S.restSince) / 1000;
  if (still > 4 && still < 4.3) eng.update({ ...lastSample, pointerTime: 0 }, 1);
  if (DEBUG) $("debug").textContent = `voices ${eng.activeVoices()} · pointer→param ${eng.voiceLog.length ? fmt(eng.voiceLog.reduce((a, b) => a + b, 0) / eng.voiceLog.length, 1) : "–"} ms · outputLatency ${eng.ctx && eng.ctx.outputLatency ? fmt(eng.ctx.outputLatency * 1000) : "n/a"} ms · base ${eng.ctx ? fmt(eng.ctx.baseLatency * 1000, 1) : "–"} ms · reduced motion ${reduceMotion}`;
}, 300);

// ---------- view: fit, zoom, pan
function fit() {
  const W = cv.clientWidth - insetR(), H = cv.clientHeight - insetB(), s = canvasScale();
  S.view.k = 1; S.view.x = (W - P.w * s) / 2; S.view.y = (H - P.h * s) / 2;
}
function zoomAt(f, sx, sy) {
  const k0 = S.view.k, k1 = Math.max(1, Math.min(12, k0 * f));
  S.view.x = sx - (sx - S.view.x) * (k1 / k0); S.view.y = sy - (sy - S.view.y) * (k1 / k0); S.view.k = k1;
  if (k1 === 1) fit();
  wake.length = 0; kick();
}
const toLL = (sx, sy) => { const k = canvasScale() * S.view.k; return ll((sx - S.view.x) / k, (sy - S.view.y) / k); };
const toScreen = (lon, lat) => { const [x, y] = px(lon, lat), k = canvasScale() * S.view.k; return [x * k + S.view.x, y * k + S.view.y]; };
// pointer position in canvas css pixels from client coordinates (offsetX is unreliable under pointer capture in some engines)
const rel = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };

// ---------- pointer: one finger sounds, two fingers zoom and pan; a long press keeps a bookmark
const ptrs = new Map(); let pinch = null, press = null;
cv.addEventListener("pointerdown", async (e) => {
  e.preventDefault();
  try { cv.setPointerCapture(e.pointerId); } catch { /* not every pointer can be captured */ }
  const p = rel(e); ptrs.set(e.pointerId, p);
  stopAll();
  if (!eng.on) {
    await startSound();
    if (!ptrs.has(e.pointerId)) { S.pointerTime = performance.now(); touchAt(...toLL(p[0], p[1] - (e.pointerType === "mouse" ? 0 : 46))); return; }   // a quick tap lifted while the audio started: play the place, no long press
  }
  if (ptrs.size === 2) { clearTimeout(press && press.t); press = null; const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; return; }
  S.touching = e.pointerType === "touch" || e.pointerType === "pen";
  const lift = S.touching ? 46 : 0;
  S.pointerTime = performance.now(); touchAt(...toLL(p[0], p[1] - lift));
  if (S.touching) press = { x: p[0], y: p[1], t: setTimeout(() => { press = null; addBookmark(); }, 700) };
});
cv.addEventListener("pointermove", (e) => {
  const p = rel(e);
  if (!ptrs.has(e.pointerId)) { if (e.pointerType === "mouse" && eng.on && e.buttons === 0 && $("hover").checked) { S.touching = false; S.pointerTime = performance.now(); touchAt(...toLL(...p)); } return; }
  ptrs.set(e.pointerId, p);
  if (press && Math.hypot(p[0] - press.x, p[1] - press.y) > 10) { clearTimeout(press.t); press = null; }
  if (ptrs.size === 2 && pinch) {
    const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    S.view.x += m[0] - pinch.m[0]; S.view.y += m[1] - pinch.m[1]; zoomAt(d / pinch.d, m[0], m[1]); pinch = { d, m }; return;
  }
  if (ptrs.size === 1) { const lift = S.touching ? 46 : 0; S.pointerTime = performance.now(); touchAt(...toLL(p[0], p[1] - lift)); }
});
const up = (e) => { ptrs.delete(e.pointerId); if (press) { clearTimeout(press.t); press = null; } if (ptrs.size < 2) pinch = null; if (ptrs.size === 0) { S.touching = false; S.lifted = true; eng.lift(); kick(); } };
cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
cv.addEventListener("pointerleave", () => clearTimeout(S.restT));   // leaving the map is not resting at its edge
cv.addEventListener("contextmenu", (e) => e.preventDefault());     // a long press is a bookmark, not a menu
cv.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), ...rel(e)); }, { passive: false });

// ---------- keyboard: arrows move the cursor, + and - zoom, Enter reads, Space starts or stops, B bookmarks, P plays
cv.addEventListener("keydown", async (e) => {
  if (!S.cursor) S.cursor = [-87.5, 47.6];
  const stepPx = (e.shiftKey ? 60 : 14) / (canvasScale() * S.view.k);
  const [x, y] = px(...S.cursor); let nx = x, ny = y;
  if (e.key === "ArrowLeft") nx -= stepPx; else if (e.key === "ArrowRight") nx += stepPx;
  else if (e.key === "ArrowUp") ny -= stepPx; else if (e.key === "ArrowDown") ny += stepPx;
  else if (e.key === "+" || e.key === "=") { const [sx, sy] = toScreen(...S.cursor); zoomAt(1.5, sx, sy); return; }
  else if (e.key === "-") { const [sx, sy] = toScreen(...S.cursor); zoomAt(1 / 1.5, sx, sy); return; }
  else if (e.key === "Enter") { $("readout").textContent = ""; setTimeout(() => ($("readout").textContent = describe(lastSample || sample(...S.cursor))), 30); return; }
  else if (e.key === " ") { e.preventDefault(); eng.on ? stopSound() : startSound(); return; }
  else if (e.key === "b" || e.key === "B") { addBookmark(); return; }
  else if (e.key === "p" || e.key === "P") { togglePlay(); return; }
  else return;
  e.preventDefault();
  stopAll();
  if (!eng.on) await startSound();
  S.pointerTime = performance.now(); touchAt(...ll(nx, ny), "key");
});

async function startSound() { await eng.start(); $("sound").textContent = "Stop sound"; $("sound").setAttribute("aria-pressed", "true"); if (S.cursor) touchAt(...S.cursor, "quiet"); }
function stopSound() { stopAll(); eng.stop(); $("sound").textContent = "Start sound"; $("sound").setAttribute("aria-pressed", "false"); if (lastSample) hud(lastSample); }

// ---------- motion along paths: walks, the bookmark tour (one runner; any touch or key stops it)
let run = 0;   // a token: a new run or a stop makes older runs give up
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function glide(pts, token, mode = "key") {   // pts: [lon, lat, t seconds]; resolves false if stopped
  return new Promise((resolve) => {
    const t0 = performance.now(), end = pts[pts.length - 1][2];
    const stepf = () => {
      if (token !== run) return resolve(false);
      const t = (performance.now() - t0) / 1000;
      if (t >= end) { touchAt(pts[pts.length - 1][0], pts[pts.length - 1][1], mode); return resolve(true); }
      let k = 0; while (pts[k + 1][2] < t) k++;
      const a = pts[k], b = pts[k + 1], f = (t - a[2]) / (b[2] - a[2]);
      S.pointerTime = 0; touchAt(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, "quiet");
      requestAnimationFrame(stepf);
    };
    requestAnimationFrame(stepf);
  });
}
const WALKS = {
  river: { label: "River to the ice", pts: [[-92.55, 47.35, 0], [-92.35, 47.0, 8], [-92.1, 46.76, 16], [-91.4, 47.0, 24], [-90.2, 47.6, 32], [-89.1, 48.3, 40], [-88.45, 48.6, 48]] },
  storm: { label: "The storm crossing", pts: [[-91.6, 47.2, 0], [-90.4, 47.35, 6], [-89.0, 47.5, 12], [-87.6, 47.6, 20], [-87.2, 47.7, 30]] },
  lastice: { label: "The last ice", pts: [[-86.4, 47.3, 0], [-85.6, 47.6, 9], [-85.15, 47.85, 18], [-84.95, 47.2, 27], [-84.8, 46.72, 36], [-84.55, 46.52, 45]] },
  first: { label: "Listen first", pts: [[-91.9, 46.85, 0], [-90.0, 47.4, 5], [-88.0, 47.7, 10], [-86.2, 47.4, 15], [-84.9, 46.75, 20]] },
};
async function walk(name) {
  stopAll(); if (!eng.on) await startSound();
  const w = WALKS[name], token = ++run;
  $("readout").textContent = `${w.label}: ${w.pts[w.pts.length - 1][2]} seconds. Press any arrow key or touch the map to stop.`;
  await glide(w.pts, token);
}
function stopAll() { run++; if (playing) stopPlay(); setTourButton(false); eng.setGlide(false); }

// ---------- play the days (D439): a day every three seconds, the picture crossfading and the sound gliding
let playing = false, playTimer = 0;
function setPlayButton() { const b = $("play"); b.textContent = playing ? "Pause the days" : "Play the days"; b.setAttribute("aria-pressed", String(playing)); }
async function togglePlay() { if (playing) { stopPlay(); return; } stopAll(); await startPlay(); }
async function startPlay() {
  if (!eng.on) await startSound();
  if (!S.cursor) { const c = S.places.regions.find((r) => r.name === "Central basin"); S.cursor = [c.lon, c.lat]; }
  if (S.day >= S.meta.dates.length - 1) await setDay(0, { fade: true, mode: "play" });
  playing = true; eng.setGlide(true); setPlayButton();
  $("readout").textContent = `Playing the days from ${dayText()}, three seconds a day. Press Pause, or touch the map, to stop.`;
  const next = async () => {
    if (!playing) return;
    if (S.day >= S.meta.dates.length - 1) { stopPlay(); $("readout").textContent = `The days have played to ${dayText()}.`; return; }
    await setDay(S.day + 1, { fade: true, mode: "play" });
    playTimer = setTimeout(next, DAY_S * 1000);
  };
  playTimer = setTimeout(next, DAY_S * 1000);
}
function stopPlay() { playing = false; clearTimeout(playTimer); eng.setGlide(false); setPlayButton(); }

// ---------- bookmarks and the tour (D439): kept in this browser; a link carries them to another
function bmLabel(b) {
  const keep = S.day; S.day = b.day; const s = sample(b.lon, b.lat); S.day = keep;
  return `${placeName(s)}, ${dayText(b.day)}`;
}
function saveBookmarks() { store.set("bookmarks", S.bookmarks.map(({ lon, lat, day }) => ({ lon, lat, day }))); }
function addBookmark(where) {
  const at = where || S.cursor;
  if (!at) { $("readout").textContent = "Move the cursor to a place first, then bookmark it."; return; }
  const b = { lon: +at[0].toFixed(4), lat: +at[1].toFixed(4), day: S.day };
  $("bm-fold").open = true;
  if (S.bookmarks.some((x) => x.day === b.day && Math.abs(x.lon - b.lon) < 0.02 && Math.abs(x.lat - b.lat) < 0.02)) { $("readout").textContent = "That place and day is already bookmarked."; return; }
  S.bookmarks.push(b); saveBookmarks(); buildBookmarks(); kick();
  $("readout").textContent = `Bookmarked: ${bmLabel(b)}. ${S.bookmarks.length} in the tour.`;
}
function buildBookmarks() {
  const ul = $("bookmarks"); ul.textContent = "";
  $("bm-empty").hidden = S.bookmarks.length > 0;
  $("tour").disabled = S.bookmarks.length < 1; $("bm-link").disabled = S.bookmarks.length < 1; $("bm-clear").disabled = S.bookmarks.length < 1;
  S.bookmarks.forEach((b, i) => {
    const li = document.createElement("li");
    const go = document.createElement("button"); go.type = "button"; go.className = "bm-go"; go.textContent = `${i + 1}. ${bmLabel(b)}`;
    go.addEventListener("click", async () => { stopAll(); if (!eng.on) await startSound(); await setDay(b.day, { fade: true }); S.pointerTime = 0; touchAt(b.lon, b.lat, "key"); });
    const rm = document.createElement("button"); rm.type = "button"; rm.className = "bm-rm"; rm.textContent = "Remove"; rm.setAttribute("aria-label", `Remove bookmark ${i + 1}`);
    rm.addEventListener("click", () => { S.bookmarks.splice(i, 1); saveBookmarks(); buildBookmarks(); kick(); });
    li.append(go, rm); ul.append(li);
  });
}
function setTourButton(on) { const b = $("tour"); b.textContent = on ? "Stop the tour" : "Play the tour"; b.setAttribute("aria-pressed", String(on)); b.dataset.on = on ? "1" : ""; }
async function tour() {
  if ($("tour").dataset.on) { stopAll(); return; }
  stopAll(); if (!eng.on) await startSound();
  const token = ++run; setTourButton(true);
  for (let i = 0; i < S.bookmarks.length; i++) {
    const b = S.bookmarks[i];
    if (b.day !== S.day) { eng.setGlide(true); await setDay(b.day, { fade: true, mode: "quiet" }); }
    const from = S.cursor || [b.lon, b.lat];
    eng.setGlide(false);
    if (!(await glide([[from[0], from[1], 0], [b.lon, b.lat, 2.5]], token, "quiet"))) return;
    $("readout").textContent = `Bookmark ${i + 1} of ${S.bookmarks.length}. ${describe(lastSample)}`;
    await sleep(6000); if (token !== run) return;
  }
  setTourButton(false);
}
function bookmarkLink() {
  const enc = S.bookmarks.map((b) => `${b.lon},${b.lat},${S.meta.dates[b.day].slice(5)}`).join(";");
  return `${location.origin}${location.pathname}#tour=${enc}`;
}
function readHashBookmarks() {
  const m = location.hash.match(/tour=([^&]+)/); if (!m) return null;
  const out = [];
  let raw; try { raw = decodeURIComponent(m[1]); } catch { return null; }
  for (const part of raw.split(";")) {
    const [lon, lat, md] = part.split(","); const day = S.meta.dates.indexOf(`2026-${md}`);
    if (Number.isFinite(+lon) && Number.isFinite(+lat) && day >= 0) out.push({ lon: +lon, lat: +lat, day });
  }
  return out.length ? out : null;
}

// ---------- places (TalkBack: swipe through the list, double-tap to go there, D422); each carries the day's state
// a river mouth's place: the nearest land cell of that river's own system, within about 25 km, near its channel
function onRiver(m) {
  const r = S.meta.river, i0 = Math.round((r.north - m.lat) / r.res), j0 = Math.round((m.lon - r.west) / r.res), n = r.ny * r.nx;
  let best = null, bd = Infinity;
  for (let di = -25; di <= 25; di++) for (let dj = -25; dj <= 25; dj++) {
    const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= r.ny || j >= r.nx) continue;
    const k = i * r.nx + j; if (S.river[k] === 255 || S.river[2 * n + k] + 256 * S.river[3 * n + k] !== m.system) continue;
    const d = Math.hypot(di, dj * Math.cos(m.lat * Math.PI / 180)) + 0.5 * S.river[k] + (S.river[4 * n + k] < 2 ? 4 : 0);   // near, on the channel, a little inland
    if (d < bd) { bd = d; best = [r.west + j * r.res, r.north - i * r.res]; }
  }
  return best || [m.lon, m.lat];
}
function buildPlaces() {
  const lakeUl = $("places-lake"), riverUl = $("places-river"); lakeUl.textContent = ""; riverUl.textContent = "";
  const add = (ul, name, lon, lat, kind, ref, inner) => { const li = document.createElement("li"); const b = document.createElement("button"); b.type = "button"; b.className = `place ${kind}`;
    b.innerHTML = inner; b.querySelector(".pn").textContent = name; b.dataset.kind = kind; b.dataset.ref = ref; b.dataset.name = name;
    b.addEventListener("click", async () => { stopAll(); if (!eng.on) await startSound(); S.pointerTime = 0; touchAt(lon, lat, "key"); });
    const on = () => { S.hl = { kind, ref }; kick(); }, off = () => { if (S.hl && S.hl.ref === ref && S.hl.kind === kind) { S.hl = null; kick(); } };
    b.addEventListener("pointerenter", on); b.addEventListener("focus", on); b.addEventListener("pointerleave", off); b.addEventListener("blur", off);
    li.append(b); ul.append(li); };
  // lake regions in the order of their notes, which runs west to east
  [...S.places.regions].sort((a, b) => REGION_ORDER.indexOf(a.name) - REGION_ORDER.indexOf(b.name)).forEach((r) =>
    add(lakeUl, r.name, r.lon, r.lat, "lake", S.meta.regions.indexOf(r.name),
      `<span class="sw" aria-hidden="true"><i></i></span><span class="pt"><span class="pn"></span><span class="pv"></span></span><span class="nt" aria-hidden="true"></span>`));
  // river mouths west to east, each with its gauge's flow over the 35 days as a small line, the day marked
  S.places.mouths.map((m) => [m, onRiver(m)]).sort((a, b) => a[1][0] - b[1][0]).forEach(([m, [lo, la]]) =>
    add(riverUl, `${RIVER_NAMES[m.system] || "River"} River mouth`, lo, la, "river", m.system,
      `<span class="pt"><span class="pn"></span><span class="pv"></span></span>${spark(m.system)}`));
  updatePlaces();
}
function spark(system) {
  const rs = S.meta.river.systems, g = rs.gauged[String(system)] || rs.gauged[String(rs.borrow[String(system)])];
  if (!g) return `<svg class="spk" aria-hidden="true" viewBox="0 0 70 22"></svg>`;
  const q = g.q, v = q.filter((x) => x != null), lo = Math.min(...v), hi = Math.max(...v), n = q.length;
  const pts = q.map((x, i) => x == null ? null : `${(2 + 66 * i / (n - 1)).toFixed(1)},${(19 - 16 * (x - lo) / (hi - lo || 1)).toFixed(1)}`).filter(Boolean).join(" ");
  return `<svg class="spk" aria-hidden="true" viewBox="0 0 70 22" data-lo="${lo}" data-hi="${hi}" data-n="${n}"><polyline points="${pts}"/><circle r="2.4"/></svg>`;
}
function updatePlaces() {
  const ice = regionIce(S.day);
  const hid = (t) => `<span aria-hidden="true">${t}</span>`, sr = (t) => `<span class="sr">${t}</span>`;
  document.querySelectorAll("#places .place").forEach((b) => {
    const pv = b.querySelector(".pv");
    if (b.dataset.kind === "lake") {
      const v = ice ? ice[+b.dataset.ref] : 0, nn = noteName(regionNote(b.dataset.name));
      pv.innerHTML = `${v < 3 ? "open" : `ice ${fmt(v)} %`}${sr(", note " + spoken(nn))}`;
      b.querySelector(".sw i").style.height = `${Math.round(v)}%`;
      b.querySelector(".nt").textContent = `♪ ${nn}`;
      b.classList.toggle("iced", v >= 3);
    } else {
      const f = riverFlow(+b.dataset.ref), c = f && f.change != null ? f.change : 0;
      pv.innerHTML = !f ? "no gauge" : f.change == null ? "gauged" : c >= 0.08 ? `${hid("↑")}${sr("rising")} ${fmt(c * 100)} %` : c <= -0.08 ? `${hid("↓")}${sr("falling")} ${fmt(-c * 100)} %` : "steady";
      const svg = b.querySelector(".spk"), dot = svg && svg.querySelector("circle");
      if (dot && f) { const lo = +svg.dataset.lo, hi = +svg.dataset.hi, n = +svg.dataset.n;
        dot.setAttribute("cx", (2 + 66 * S.day / (n - 1)).toFixed(1)); dot.setAttribute("cy", (19 - 16 * (f.q - lo) / (hi - lo || 1)).toFixed(1)); dot.style.display = ""; }
      else if (dot) dot.style.display = "none";
      b.dataset.trend = !f || f.change == null ? "" : c >= 0.08 ? "up" : c <= -0.08 ? "down" : "";
    }
  });
}
async function stepBtn(dx, dy) { if (!S.cursor) S.cursor = [-87.5, 47.6]; stopAll(); if (!eng.on) await startSound(); const [x, y] = px(...S.cursor); const st = 30 / (canvasScale() * S.view.k); S.pointerTime = 0; touchAt(...ll(x + dx * st, y + dy * st), "key"); }

// ---------- the mixer (D438): a level per voice, the falling-snow and wind voices, speaker or earbuds; kept in this browser
function saveSettings() { store.set("settings", { snowfall: eng.snowfallKind, wind: eng.windKind, speaker: eng.speaker, levels: eng.levels }); }
function buildLevels() {
  const box = $("levels"); box.textContent = "";
  for (const [k, label] of VOICES) {
    const id = `lv-${k}`, row = document.createElement("div"); row.className = "lv";
    row.innerHTML = `<label for="${id}"></label><input type="range" id="${id}" min="0" max="1.5" step="0.05"><output for="${id}"></output>`;
    row.querySelector("label").textContent = label;
    const inp = row.querySelector("input"), out = row.querySelector("output");
    const show = () => { const v = +inp.value; out.textContent = v === 0 ? "off" : `${v > 1 ? "+" : ""}${fmt(20 * Math.log10(v), 0)} dB`; inp.setAttribute("aria-valuetext", out.textContent); };
    inp.value = eng.levels[k]; show();
    inp.addEventListener("input", () => { eng.setLevel(k, +inp.value); show(); saveSettings(); });
    box.append(row);
  }
}
function buildMixer() {   // once: the pickers and the reset keep their listeners; the reset rebuilds only the level rows
  buildLevels();
  const sf = $("snowfall"); sf.textContent = "";
  for (const [k, t] of Object.entries(SNOWFALL)) { const o = document.createElement("option"); o.value = k; o.textContent = t; sf.append(o); }
  sf.value = eng.snowfallKind; sf.addEventListener("change", () => { eng.setSnowfall(sf.value); saveSettings(); });
  const wd = $("windkind"); wd.textContent = "";
  for (const [k, t] of Object.entries(WINDS)) { const o = document.createElement("option"); o.value = k; o.textContent = t; wd.append(o); }
  wd.value = eng.windKind; wd.addEventListener("change", () => { eng.setWind(wd.value); saveSettings(); });
  document.querySelectorAll("input[name=out]").forEach((r) => { r.checked = (r.value === "speaker") === eng.speaker;
    r.addEventListener("change", () => { eng.setSpeaker(r.value === "speaker" && r.checked); saveSettings(); }); });
  $("mix-reset").addEventListener("click", () => { VOICES.forEach(([k]) => eng.setLevel(k, 1)); saveSettings(); buildLevels(); });
}

// ---------- date rail
async function loadDay(d) {
  if (!S.lakeDays.has(d)) S.lakeDays.set(d, await gz(`data/lake_${S.meta.dates[d].replaceAll("-", "")}.bin.gz`));
}
async function setDay(d, { fade = false, mode = "key" } = {}) {
  await loadDay(d); S.day = d;
  const lbl = dayText(d, { weekday: "short", day: "numeric", month: "long", year: "numeric" });
  $("daylabel").textContent = lbl; $("rail").value = d; $("rail").setAttribute("aria-valuetext", lbl);
  drawLayer(fade); kick(); updatePlaces();
  if (S.cursor) touchAt(...S.cursor, mode);
}

// ---------- boot
(async function boot() {
  try {
    const [meta, rj] = await Promise.all([J("data/meta.json"), J("img/relief.json")]);
    S.meta = meta; Object.assign(P, { W: rj.W, S: rj.S, E: rj.E, N: rj.N, w: rj.width, h: rj.height });
    const img = new Image(); img.src = innerWidth < 900 ? "img/relief_half.webp" : "img/relief.webp";
    const mask = new Image(); mask.src = "img/lake_mask.png";
    await Promise.all([img.decode(), mask.decode()]); S.relief = img; S.lakeMask = mask;
    const day0 = Math.max(0, meta.dates.indexOf(qs.get("day") || meta.open_day));
    [S.lakeStatic, S.land, S.sky, S.river, S.rivers, S.outline, S.places] = await Promise.all([
      gz("data/lake_static.bin.gz"), gz("data/land.bin.gz"), gz("data/sky.bin.gz"), gz("data/river.bin.gz"),
      J("data/rivers.json"), J("data/outline.json"), J("data/places.json")]);
    $("rail").max = meta.dates.length - 1; $("rail").value = day0;
    fit(); await setDay(day0); buildPlaces(); buildMixer();
    const fromLink = readHashBookmarks();
    S.bookmarks = fromLink || store.get("bookmarks", []).filter((b) => b && b.day >= 0 && b.day < meta.dates.length);
    if (fromLink) { saveBookmarks(); $("readout").textContent = `A tour of ${fromLink.length} bookmarks came with the link. Play the tour below the map.`; }
    buildBookmarks(); kick();
    const at = (qs.get("at") || "").split(",").map(Number);     // ?at=lon,lat opens with the cursor on a place
    if (at.length === 2 && at.every(Number.isFinite)) touchAt(at[0], at[1], "key");
    $("status").textContent = "";
    // prefetch the other days quietly
    const pre = [];
    for (let d = 0; d < meta.dates.length; d++) if (d !== day0) pre.push(loadDay(d));
    Promise.all(pre).then(() => { updatePlaces(); buildBookmarks(); });
    if (qs.has("selftest")) { await Promise.all(pre); await selftest(); }
  } catch (err) {
    $("status").textContent = `The map could not load: ${err.message}. It needs a browser with DecompressionStream (Firefox 113 or later).`;
    throw err;
  }
})();

// ---------- self-test (?selftest): fixed points, the words, pictures, the voice count, the new controls; posted to the test server
async function selftest() {
  const out = { ok: true, points: [], days: S.meta.dates.length, loadedDays: S.lakeDays.size };
  const m = S.meta.lake, arr = S.lakeDays.get(S.day);
  for (const [i, j] of [[100, 300], [150, 250], [60, 520]]) {
    const lon = m.lon0 + j * m.dlon, lat = m.lat0 + i * m.dlat, L = sampleLake(lon, lat);
    out.points.push({ lon: +lon.toFixed(4), lat: +lat.toFixed(4), grid_ice: lakeAt(arr, 0, i, j), grid_sst_c: lakeAt(arr, 3, i, j) * 0.02,
      sampled: L && { ice: L.ice, sst: L.sst, depth: L.depth, region: S.meta.regions[L.region - 1] } });
  }
  const spots = { stlouis: [-92.35, 47.0], westernArm: [-91.3, 47.0], blackBay: [-88.4, 48.62], centralBasin: [-87.6, 47.7],
    whitefish: [-84.8, 46.7], nipigonLand: [-88.3, 49.6], outside: [-92.9, 50.6] };
  out.words = {}; out.cues = {};
  try {
    await eng.start();
    for (const [k, [lo, la]] of Object.entries(spots)) {
      const s = sample(lo, la); eng.update(s, 0); await sleep(120);
      out.words[k] = describe(s); out.cues[k] = eng.cue(); out[`seat_${k}`] = { lake: s.lake, land: s.land, outside: s.outside, ice: s.ice, swe: s.swe, river: s.river, crackle: s.crackle, shear: s.shear, wind: s.wind, gust: s.gust, gustiness: eng.gustiness };
      out.voices = Math.max(out.voices || 0, eng.activeVoices());
    }
    out.audioState = eng.ctx.state;
    // every falling-snow and wind voice and speaker mode, at the storm (2 April, Western Arm shore)
    for (const k of Object.keys(SNOWFALL)) { eng.setSnowfall(k); await sleep(60); }
    for (const k of Object.keys(WINDS)) { eng.setWind(k); await sleep(60); }
    eng.setSpeaker(true); await sleep(60); eng.setSpeaker(false); eng.setSnowfall("felt"); eng.setWind("breath");
    out.mixer = Object.keys(eng.mix).length;
  } catch (e) { out.audioError = String(e); }
  out.regionIce = regionIce(S.day).map((v) => Math.round(v));
  out.placeLabels = [...document.querySelectorAll("#places .place")].slice(0, 3).map((b) => b.textContent);
  S.cursor = spots.blackBay; touchAt(...spots.blackBay, "quiet"); draw();
  out.hud = $("hud").textContent;
  const post = (path, body) => fetch(path, { method: "POST", body: JSON.stringify(body) });
  await post("/__shot", { name: "full", png: cv.toDataURL("image/png") });
  zoomAt(4, ...toScreen(-88.6, 48.4)); draw();
  await post("/__shot", { name: "zoom_thunder", png: cv.toDataURL("image/png") });
  fit(); await setDay(S.meta.dates.indexOf("2026-03-05")); layerPrev = null; draw();
  await post("/__shot", { name: "mar05", png: cv.toDataURL("image/png") });
  // bookmarks and the link round trip (then cleared so the test leaves no trace)
  const keep = S.bookmarks; S.bookmarks = []; S.cursor = spots.whitefish; addBookmark(); S.cursor = spots.westernArm; addBookmark();
  out.bookmarkLink = bookmarkLink(); out.bookmarkLabels = S.bookmarks.map(bmLabel);
  S.bookmarks = keep; saveBookmarks(); buildBookmarks();
  // play: two days advance
  const d0 = S.day; await startPlay(); await sleep(DAY_S * 2000 + 600); out.playAdvanced = S.day - d0; stopPlay();
  await post("/__result", out);
}

$("rail").addEventListener("input", (e) => { stopAll(); setDay(+e.target.value); });
$("sound").addEventListener("click", () => (eng.on ? stopSound() : startSound()));
$("play").addEventListener("click", togglePlay);
$("bm-add").addEventListener("click", () => addBookmark(S.restPt || S.cursor));
// B and P work anywhere on the page, not only with the map focused (but not while typing)
document.addEventListener("keydown", (e) => {
  if (e.target === cv || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("input[type=text], textarea, select")) return;
  if (e.key === "b" || e.key === "B") { e.preventDefault(); addBookmark(); }
  else if (e.key === "p" || e.key === "P") { e.preventDefault(); togglePlay(); }
});
$("tour").addEventListener("click", tour);
$("bm-clear").addEventListener("click", () => { S.bookmarks = []; saveBookmarks(); buildBookmarks(); kick(); $("readout").textContent = "Bookmarks cleared."; });
$("bm-link").addEventListener("click", async () => {
  const url = bookmarkLink(); $("bm-url").value = url; $("bm-url").hidden = false;
  try { await navigator.clipboard.writeText(url); $("readout").textContent = "Link to this tour copied."; } catch { $("bm-url").select(); $("readout").textContent = "The link is in the box below; copy it from there."; }
});
document.querySelectorAll("[data-walk]").forEach((b) => b.addEventListener("click", () => walk(b.dataset.walk)));
document.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => { const [dx, dy] = b.dataset.step.split(",").map(Number); stepBtn(dx, dy); }));
// ---------- full screen: the map fills the screen, the controls fold into a panel (Esc or the button leaves)
const fsBtn = $("fs");
function setFs(on) {
  document.body.classList.toggle("fs", on);
  document.body.classList.toggle("panel-closed", on && matchMedia("(max-width: 700px)").matches);   // a phone starts with the panel folded
  $("panel-toggle").setAttribute("aria-expanded", String(!document.body.classList.contains("panel-closed")));
  fsBtn.setAttribute("aria-pressed", String(on)); fsBtn.setAttribute("aria-label", on ? "Leave full screen" : "Full screen"); fsBtn.title = fsBtn.getAttribute("aria-label");
  fsBtn.textContent = on ? "⤡" : "⤢";
  requestAnimationFrame(() => { if (P.w) { fit(); wake.length = 0; kick(); } });
}
fsBtn.addEventListener("click", async () => {
  const on = !document.body.classList.contains("fs");
  if (on) { try { if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen(); } catch { /* not allowed here: the page still fills the window */ } setFs(true); }
  else { if (document.fullscreenElement) await document.exitFullscreen().catch(() => {}); setFs(false); }
});
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("fs")) setFs(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("fs") && !document.fullscreenElement) setFs(false); });
$("panel-toggle").addEventListener("click", () => { const closed = document.body.classList.toggle("panel-closed"); $("panel-toggle").setAttribute("aria-expanded", String(!closed)); requestAnimationFrame(() => { fit(); kick(); }); });
$("zin").addEventListener("click", () => { const c = S.cursor ? toScreen(...S.cursor) : [cv.clientWidth / 2, cv.clientHeight / 2]; zoomAt(1.6, ...c); });
$("zout").addEventListener("click", () => { const c = S.cursor ? toScreen(...S.cursor) : [cv.clientWidth / 2, cv.clientHeight / 2]; zoomAt(1 / 1.6, ...c); });
$("hudtoggle").addEventListener("change", (e) => { document.body.classList.toggle("nohud", !e.target.checked); store.set("hud", e.target.checked); });
$("hudtoggle").checked = store.get("hud", true); document.body.classList.toggle("nohud", !$("hudtoggle").checked);
addEventListener("resize", () => { if (!P.w) return; fit(); wake.length = 0; kick(); });
if (DEBUG) $("debug").hidden = false;

// in the Day 28 wrapper page's frame: report the page height so the frame fits it
if (window.parent !== window) {
  document.body.classList.add("framed");   // the wrapper page carries the title
  const report = () => document.body.classList.contains("fs") || window.parent.postMessage({ day28Height: Math.ceil(document.querySelector("main").getBoundingClientRect().bottom + scrollY) }, location.origin);   // the content, not the frame: documentElement.scrollHeight never shrinks below the frame, so a closed fold left a gap
  new ResizeObserver(report).observe(document.querySelector("main")); addEventListener("load", report);
}
