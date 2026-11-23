import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import { useDimensions } from "@/hook/use-dimensions";
import { isRise, key, longDate, pcClass, pcStyle, riseRadius, riseStep, type Gauge } from "@/data";
import { asset, imageBox, loadFineCell, makeProjection, type Basemap, type Place } from "@/map/basemap";
import { boxOf, hits, straightest, textW, type Box, type Pt } from "@/map/labels";
import { INKS, RECIPES, RIVER_WIDTH, pulseWidth, type BaseKey, type Inks, type Theme } from "@/map/palette";
import { Compass, Locator, Neatline, ScaleBar, edgeTicks, metresPerPx, trueNorth } from "@/map/furniture";

// The map, in four layers (a canvas prototype showed Firefox could not repaint large SVG images and paths at
// frame rate):
//   base canvas   relief images (the land tint clipped to the OSM coast), urban areas, basins, rivers with no
//                 donor gauge, lakes over them, divides, borders; moved by a CSS transform during a gesture,
//                 redrawn once when the gesture ends
//   pulse canvas  rivers that follow a donor gauge (the river pulse), lakes over them; moved the same way,
//                 redrawn on day steps
//   data canvas   the gauges, the chosen gauge's name and the outline of a basin under the pointer, redrawn every
//                 frame (433 dots)
// Reaches of 10 to 300 km2 load by 1-degree cell once the zoom passes FINE_K.
//   SVG           labels and the site's map furniture; labels move with the CSS transform, furniture updates at rest
// D3 still does the projection, the zoom maths and the path strings.

export type Mode = "rise" | "normal";
export type FlowMode = "today" | "mean";
export type ZoomCmd = { n: number; kind: "in" | "out" | "reset" | "to"; at?: [number, number] };   // "to": centre on lon, lat

type Props = {
  width: number; height: number; base: Basemap; gauges: Gauge[]; start: string; day: number;
  mode: Mode; flowMode: FlowMode; baseKey: BaseKey; theme: Theme; full: boolean;
  selected: string | null; onSelect: (g: Gauge | null) => void;
  onHover: (h: { g: Gauge; x: number; y: number } | null) => void;
  onView?: (at: [number, number, number]) => void;
  zoomCmd: ZoomCmd; initialAt?: [number, number, number] | null;
  furniture?: { cartouche: boolean };
  basin: number | null;                                  // the basin to outline (chosen, or under the pointer)
  onBasin?: (id: number | null, pick: boolean) => void;  // watersheds map: pointer over a basin, or a click on one
};

const FINE_K = 3;   // zoom from which the reaches of 10 to 300 km2 load and draw

const EASE_MS = 200;
const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const loadImg = (url: string) => new Promise<HTMLImageElement>((ok, fail) => {
  const im = new Image();
  im.decoding = "async";
  im.onload = () => ok(im);
  im.onerror = () => { console.warn("relief image failed to load:", url); fail(new Error(url)); };
  im.src = url;
});

const sizeCanvas = (c: HTMLCanvasElement, w: number, h: number) => {
  const dpr = DPR(), pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
  const ctx = c.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
};

// What a gauge looks like on day i, in either mode: radius, fill, stroke, and a ring for "high but not rising".
type Look = { r: number; fill: string | null; alpha: number; stroke: string; sw: number; ring: string | null };
const lookOf = (g: Gauge, i: number, mode: Mode, ink: Inks): Look => {
  if (g.q[i] === null) return { r: 2.8, fill: null, alpha: 1, stroke: ink.mute, sw: 0.9, ring: null };
  if (mode === "rise") {
    if (isRise(g, i)) {
      const r = g.rise[i] as number;
      return { r: riseRadius(r), fill: ink.amberRamp[riseStep(r)], alpha: 0.9, stroke: ink.paper, sw: 0.7, ring: null };
    }
    const high = (g.pc[i] ?? 0) >= 95;
    return { r: 3.0, fill: ink.calm, alpha: 0.6, stroke: ink.paper, sw: 0.5, ring: high ? ink.amber : null };
  }
  const p = g.pc[i];
  if (p === null) return { r: 2.8, fill: null, alpha: 1, stroke: ink.mute, sw: 0.9, ring: null };
  return { ...pcStyle(ink, pcClass(p)), ring: null };
};

// The radius a gauge held at its strongest in the two days before (the fading high-water ring).
const recentPeak = (g: Gauge, i: number, mode: Mode, ink: Inks) => {
  let best = 0, ago = 0;
  for (let b = 1; b <= 2 && i - b >= 0; b++) {
    const l = lookOf(g, i - b, mode, ink);
    if (l.fill && l.fill !== ink.calm && l.r > best) { best = l.r; ago = b; }
  }
  return { r: best, ago };
};

// Labels and furniture, in screen pixels at the settled zoom. Memoised: a day step does not touch it.
// Labels go down in one pass, most important first, and none overlaps another or the furniture:
// flood towns, cities, the hand-placed river names, lakes and reservoirs (largest first), gauged rivers, peaks.
type RiverLab = { id: string; name: string; d: string; fs: number; kind: "river" };
type LakeLab = { id: string; name: string; x: number; y: number; ang: number; fs: number; kind: "lake" };
type PlaceLab = Place & { x: number; y: number; anchor: "start" | "end"; fs: number };

const Overlay = React.memo(({ width, height, base, fit, z, baseKey, theme, labelsRef, caption, cartouche, full }: {
  width: number; height: number; base: Basemap; fit: { k: number; t: [number, number] }; z: d3.ZoomTransform;
  baseKey: BaseKey; theme: Theme; labelsRef: React.RefObject<SVGGElement | null>;
  caption: { date: string; line: string; dot: string }; cartouche: boolean; full: boolean;
}) => {
  const inks = INKS[theme];
  const recipe = RECIPES[baseKey];
  const { meta } = base;
  const small = width < 560;
  const zp = useMemo(() => makeProjection(meta).scale(fit.k * z.k).translate([fit.t[0] * z.k + z.x, fit.t[1] * z.k + z.y]), [meta, fit, z]);
  const project = useCallback((ll: [number, number]) => zp(ll) as [number, number] | null, [zp]);
  const invert = useCallback((pt: [number, number]) => (zp.invert ? (zp.invert(pt) as [number, number] | null) : null), [zp]);

  // Furniture: in full screen the strips and the card hold the bottom corners, so the compass and the scale bar
  // move to the top, under the locator and the cartouche.
  const cw = small ? 170 : 236, ch = small ? 44 : 52;
  // (on a phone the toolbar covers the top, so they sit halfway down the sides)
  const compassAt = useMemo((): [number, number] => (!full ? [width - 46, height - 62] : small ? [width - 30, Math.round(height * 0.42)] : [width - 46, 142]), [full, width, height, small]);
  const scaleAt = useMemo((): [number, number] => (!full ? [24, height - 34] : small ? [20, Math.round(height * 0.42) + 30] : [24, (cartouche ? 20 + ch : 0) + 34]), [full, height, cartouche, ch, small]);
  const avoid = useMemo((): Box[] => [
    cartouche ? [0, 0, cw + 30, ch + 30] : [0, 0, 0, 0],
    [width - 110, 0, width, 112],
    [compassAt[0] - 44, compassAt[1] - 48, width, compassAt[1] + 48],
    [0, scaleAt[1] - 22, (small ? 90 : 140) + 70, scaleAt[1] + 22],
  ], [width, small, cartouche, cw, ch, compassAt, scaleAt]);

  const labels = useMemo(() => {
    const boxes: Box[] = [...avoid];
    const onMap = ([x, y]: Pt) => x > 10 && y > 10 && x < width - 10 && y < height - 10;
    const places: PlaceLab[] = [];
    const putPlace = (p: Place, fs: number) => {
      const xy = project([p.lon, p.lat]);
      if (!xy || !onMap(xy) || xy[0] < 14 || xy[1] < 14 || xy[0] > width - 14 || xy[1] > height - 14) return;
      const tw = textW(p.name, fs) + (p.elev ? 7 * fs * 0.45 : 0);
      for (const anchor of ["start", "end"] as const) {
        const x0 = anchor === "start" ? xy[0] + 5 : xy[0] - 5 - tw;
        const b: Box = [x0 - 2, xy[1] - fs, x0 + tw, xy[1] + 4];
        const dot: Box = [xy[0] - 3, xy[1] - 3, xy[0] + 3, xy[1] + 3];
        if (!hits(b, boxes) && !hits(dot, boxes)) { boxes.push(b, dot); places.push({ ...p, x: xy[0], y: xy[1], anchor, fs }); return; }
      }
    };
    const cityRank = z.k < 1.8 ? 3 : z.k < 3.5 ? 5 : 6;
    const cityFs = (p: Place) => ((p.rank ?? 9) <= 2 ? 15 : (p.rank ?? 9) <= 4 ? 13.5 : 12.5);
    base.places.filter((p) => p.kind === "town").forEach((p) => putPlace(p, 12.5));
    base.places.filter((p) => p.kind === "city" && (p.rank ?? 9) <= cityRank).sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9))
      .forEach((p) => putPlace(p, cityFs(p)));

    // Rivers on the straightest part of their line
    const rivers: RiverLab[] = [];
    const putRiver = (id: string, name: string, coords: GeoJSON.Position[], fs: number, spacing: number) => {
      const pts = coords.map((c) => project(c as [number, number])).filter(Boolean) as Pt[];
      if (pts.length < 2) return;
      const L = textW(name, fs, spacing) + 10;
      const w = straightest(pts, L, onMap);
      if (!w) return;
      const b = boxOf(w, fs * 0.6);
      if (hits(b, boxes)) return;
      boxes.push(b);
      const thin = w.filter((_, i) => i % 3 === 0 || i === w.length - 1);
      rivers.push({ id, name, d: d3.line().curve(d3.curveBasis)(thin) ?? "", fs, kind: "river" });
    };
    if (recipe.riverLabels) {
      base.rivlabels.features.forEach((f, i) => putRiver(`rl-${i}`, f.properties.name, (f.geometry as GeoJSON.LineString).coordinates, 12.5, 1.2));
    }

    // Lakes: along the long axis when the lake is long and narrow, level otherwise; only where the name fits
    const lakes: LakeLab[] = [];
    const pxPerKm = 1000 / (metresPerPx([width / 2, height / 2], invert, meta.proj.R) || 1e9);
    [...base.lakelabels].sort((a, b) => b.area - a.area).forEach((l, i) => {
      const fs = l.area >= 150 ? 12.5 : l.area >= 30 ? 11.5 : 10.5;
      const tw = textW(l.name, fs, 0.6);
      const long = l.len >= 2.2 * l.wid;
      if (long ? l.len * pxPerKm < tw * 0.95 : Math.sqrt(l.area) * pxPerKm < tw * 0.75) return;
      const xy = project([l.lon, l.lat]);
      if (!xy || !onMap(xy)) return;
      let ang = 0;
      if (long) {
        const r = (l.ang * Math.PI) / 180, d = 2;   // 2 km along the axis
        const q = project([l.lon + (Math.cos(r) * d) / (111.32 * Math.cos((l.lat * Math.PI) / 180)), l.lat + (Math.sin(r) * d) / 110.57]);
        if (q) ang = (Math.atan2(q[1] - xy[1], q[0] - xy[0]) * 180) / Math.PI;
        if (ang > 90) ang -= 180;
        if (ang < -90) ang += 180;
      }
      const a = (ang * Math.PI) / 180, hx = (Math.cos(a) * tw) / 2, hy = (Math.sin(a) * tw) / 2;
      const b = boxOf([[xy[0] - hx, xy[1] - hy], [xy[0] + hx, xy[1] + hy]], fs * 0.6);
      if (hits(b, boxes)) return;
      boxes.push(b);
      lakes.push({ id: `lk-${i}`, name: l.name, x: xy[0], y: xy[1], ang, fs, kind: "lake" });
    });

    // Gauged rivers, from the zoom their size allows
    if (recipe.riverLabels) {
      base.rivlabelsG.features.filter((f) => f.properties.minK <= z.k).sort((a, b) => a.properties.minK - b.properties.minK)
        .forEach((f, i) => putRiver(`rg-${i}`, f.properties.name, (f.geometry as GeoJSON.LineString).coordinates, 11, 0.8));
    }

    // Peaks by isolation: the high points of each range first, more as you zoom in
    base.places.filter((p) => p.kind === "peak" && (p.minK ?? 1) <= z.k && (!small || z.k >= 2))
      .sort((a, b) => (a.minK ?? 1) - (b.minK ?? 1) || (b.elev ?? 0) - (a.elev ?? 0))
      .forEach((p) => putPlace(p, 11));
    return { places, rivers, lakes };
  }, [base, project, invert, z.k, width, height, avoid, recipe.riverLabels, small, meta.proj.R]);

  const ticks = useMemo(() => edgeTicks(width, height, invert, small ? 2 : 1), [invert, width, height, small]);
  const north = useMemo(() => trueNorth(compassAt, project, invert), [compassAt, project, invert]);
  const mpp = useMemo(() => metresPerPx([scaleAt[0] + 66, scaleAt[1]], invert, meta.proj.R), [scaleAt, invert, meta.proj.R]);
  const view = useMemo((): GeoJSON.Polygon | null => {
    const ring: [number, number][] = [];
    const edge = (a: [number, number], b: [number, number]) => d3.range(6).forEach((i) => {
      const ll = invert([a[0] + ((b[0] - a[0]) * i) / 6, a[1] + ((b[1] - a[1]) * i) / 6]);
      if (ll) ring.push(ll);
    });
    edge([0, 0], [width, 0]); edge([width, 0], [width, height]); edge([width, height], [0, height]); edge([0, height], [0, 0]);
    return ring.length > 3 ? { type: "Polygon", coordinates: [[...ring, ring[0]]] } : null;
  }, [invert, width, height]);

  return (
    <svg width={width} height={height} aria-hidden="true"
      style={{ position: "absolute", inset: 0, pointerEvents: "none", ["--halo" as string]: inks.halo }}>
      <defs><clipPath id="frame"><rect x={5} y={5} width={width - 10} height={height - 10} /></clipPath></defs>
      <g clipPath="url(#frame)">
        <g ref={labelsRef} style={{ transformOrigin: "0 0", willChange: "transform" }}>
          <g fontFamily="Newsreader, Georgia, serif" fontStyle="italic" fill={inks.river}>
            {labels.rivers.map((l) => (
              <g key={l.id}>
                <path id={l.id} d={l.d} fill="none" />
                <text dy={-4} className="halo" fontSize={l.fs} letterSpacing={l.fs > 12 ? 1.2 : 0.8}>
                  <textPath href={`#${l.id}`} startOffset="50%" textAnchor="middle">{l.name}</textPath>
                </text>
              </g>
            ))}
            {labels.lakes.map((l) => (
              <text key={l.id} transform={`translate(${l.x},${l.y}) rotate(${l.ang})`} textAnchor="middle" dy="0.35em" className="halo"
                fontSize={l.fs} letterSpacing={0.6}>{l.name}</text>
            ))}
          </g>
          <g fontFamily="Newsreader, Georgia, serif">
            {labels.places.map((p) => (
              <g key={`${p.kind}-${p.name}-${p.lon}`} transform={`translate(${p.x},${p.y})`}>
                {p.kind === "peak"
                  ? <path d="M0 -4.2 L3.6 2.2 L-3.6 2.2 Z" fill={inks.mute} />
                  : <circle r={p.fs >= 15 ? 3.2 : 2.4} fill={inks.paper} stroke={inks.ink} strokeWidth={1.1} />}
                <text x={p.anchor === "start" ? 6 : -6} y={p.fs * 0.32} textAnchor={p.anchor} className="halo"
                  fontSize={p.fs} fill={p.kind === "peak" ? inks.mute : inks.ink} fontWeight={p.kind !== "peak" && p.fs >= 13.5 ? 600 : 400}
                  fontStyle={p.kind === "peak" ? "italic" : "normal"}>
                  {p.name}{p.elev ? <tspan fontFamily="IBM Plex Mono, monospace" fontSize={9} fontStyle="normal"> {p.elev.toLocaleString("en-CA")} m</tspan> : null}
                </text>
              </g>
            ))}
          </g>
        </g>
      </g>
      <Neatline w={width} h={height} ticks={ticks} inks={inks} avoid={avoid} />
      {cartouche && (
        <g transform="translate(18,20)">
          <rect width={cw} height={ch} fill={inks.paper} fillOpacity={0.9} stroke={inks.ink} strokeWidth={0.6} />
          <text x={10} y={small ? 18 : 21} fontFamily="Newsreader, Georgia, serif" fontSize={small ? 15 : 18} fill={inks.ink}>{caption.date}</text>
          <text x={10} y={small ? 35 : 41} fontFamily="IBM Plex Mono, monospace" fontSize={small ? 10 : 11} fill={inks.mute}>
            <tspan fill={caption.dot}>●</tspan> {caption.line}
          </text>
        </g>
      )}
      {!small && <Locator x={width - 58} y={64} r={34} world={base.world} view={view} inks={inks} />}
      {full && <rect x={scaleAt[0] - 8} y={scaleAt[1] - 12} width={(small ? 90 : 140) + 44} height={30} fill={inks.paper} fillOpacity={0.82} />}
      <Compass x={compassAt[0]} y={compassAt[1]} angle={north} size={small ? 30 : 38} inks={inks} />
      <ScaleBar x={scaleAt[0]} y={scaleAt[1]} mPerPx={mpp} maxPx={small ? 90 : 140} inks={inks} ends={small} />
    </svg>
  );
});

const HydroMap = (p: Props) => {
  const { width, height, base, gauges, start, day, mode, flowMode, baseKey, theme, full, selected, onSelect, onHover, onView, zoomCmd, initialAt, basin, onBasin } = p;
  const rootRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const pulseRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<SVGGElement>(null);
  const offRef = useRef<HTMLCanvasElement | null>(null);
  const offPulseRef = useRef<HTMLCanvasElement | null>(null);
  const zoomRef = useRef<d3.ZoomBehavior<HTMLDivElement, unknown> | null>(null);
  const liveZ = useRef(d3.zoomIdentity);   // every gesture frame, no React render
  const drawnZ = useRef(d3.zoomIdentity);  // the zoom the canvases were last drawn at
  const [settledZ, setSettledZ] = useState(d3.zoomIdentity);
  const [images, setImages] = useState<Record<string, HTMLImageElement> | null>(null);
  const inks = INKS[theme];
  const recipe = RECIPES[baseKey];
  const { meta } = base;

  useEffect(() => {
    let alive = true;
    const names = { tl: "tint-light-land", ts: "tint-light-sea", dl: "tint-dark-land", ds: "tint-dark-sea", sh: "shadow", li: "light" };
    Promise.all(Object.values(names).map((n) => loadImg(asset(`${n}.webp`))))
      .then((ims) => { if (alive) setImages(Object.fromEntries(Object.keys(names).map((k, i) => [k, ims[i]]))); })
      // without relief the map still works: blank images draw nothing
      .catch(() => { if (alive) setImages(Object.fromEntries(Object.keys(names).map((k) => [k, new Image()]))); });
    return () => { alive = false; };
  }, []);

  // Base projection fitted to the gauges, then fixed; zoom only scales and moves it.
  const fit = useMemo(() => {
    if (!width || !height) return null;
    const pts: GeoJSON.MultiPoint = { type: "MultiPoint", coordinates: gauges.map((g) => [g.lon, g.lat]) };
    const pr = makeProjection(meta).fitExtent([[40, 46], [width - 40, height - 40]], pts);
    return { k: pr.scale(), t: pr.translate() as [number, number], path: d3.geoPath(pr), p: pr };
  }, [meta, gauges, width, height]);
  const img = useMemo(() => (fit ? imageBox(meta, fit.k, fit.t) : null), [meta, fit]);

  // Gauges projected once into base pixels; on screen at zoom z a gauge is at (bx * z.k + z.x, by * z.k + z.y).
  const pts = useMemo(() => !fit ? [] : gauges.map((g) => {
    const xy = fit.p([g.lon, g.lat]) ?? [-9999, -9999];
    return { g, k: key(g), bx: xy[0], by: xy[1] };
  }), [gauges, fit]);

  // Path2D objects in base pixels, built once per size
  const paths = useMemo(() => {
    if (!fit) return null;
    const mk = (o: d3.GeoPermissibleObjects) => new Path2D(fit.path(o) ?? "");
    return {
      land: mk(base.land), lakes: mk(base.lakes), divides: mk(base.divides), urban: mk(base.urban),
      country: mk({ type: "FeatureCollection", features: base.borders.features.filter((f) => f.properties.kind === "country") }),
      state: mk({ type: "FeatureCollection", features: base.borders.features.filter((f) => f.properties.kind === "state") }),
      basins: base.basins.features.map((f) => ({ id: f.properties.id, tone: f.properties.tone, path: mk(f) })),
      basinById: new Map(base.basins.features.map((f) => [f.properties.id, mk(f)])),
      majors: new Map(base.majors.features.map((f) => [f.properties.pfaf4, mk(f)])),
      rivers: base.rivers.features.map((f) => ({ cls: f.properties.cls, tier: f.properties.tier, path: mk(f) })),
      pulse: base.pulse.features.map((f) => ({ g: f.properties.g, dis: f.properties.dis, tier: f.properties.tier, path: mk(f) })),
    };
  }, [base, fit]);

  // Fine reaches (10 to 300 km2), one file per 1-degree cell, fetched once the zoom passes FINE_K
  type FinePaths = { st: { cls: number; path: Path2D }[]; pu: { g: string; dis: number; path: Path2D }[] };
  const fineRef = useRef(new Map<string, FinePaths | "loading">());
  const [fineVer, setFineVer] = useState(0);
  useEffect(() => { fineRef.current = new Map(); setFineVer((v) => v + 1); }, [fit]);
  const cellSet = useMemo(() => new Set(base.fineCells.map(([x, y]) => `${x}_${y}`)), [base.fineCells]);
  const ensureFine = useCallback((t: d3.ZoomTransform) => {
    if (!fit || t.k < FINE_K || !fit.p.invert) return;
    const ll = [[0, 0], [width, 0], [0, height], [width, height], [width / 2, 0], [width / 2, height]]
      .map(([x, y]) => fit.p.invert!([(x - t.x) / t.k, (y - t.y) / t.k])).filter(Boolean) as [number, number][];
    if (!ll.length) return;
    const [x0, x1] = d3.extent(ll, (d) => d[0]) as [number, number], [y0, y1] = d3.extent(ll, (d) => d[1]) as [number, number];
    for (let cx = Math.floor(x0); cx <= Math.floor(x1); cx++) for (let cy = Math.floor(y0); cy <= Math.floor(y1); cy++) {
      const id = `${cx}_${cy}`;
      if (!cellSet.has(id) || fineRef.current.has(id)) continue;
      const map = fineRef.current;
      map.set(id, "loading");
      loadFineCell(cx, cy).then((fc) => {
        if (fineRef.current !== map) return;   // the map was resized meanwhile
        const mk = (f: GeoJSON.Feature) => new Path2D(fit.path(f) ?? "");
        map.set(id, {
          st: fc.features.filter((f) => f.properties.g === undefined).map((f) => ({ cls: f.properties.cls ?? 0, path: mk(f) })),
          pu: fc.features.filter((f) => f.properties.g !== undefined).map((f) => ({ g: f.properties.g as string, dis: f.properties.dis ?? 1, path: mk(f) })),
        });
        setFineVer((v) => v + 1);
      }).catch(() => map.delete(id));
    }
  }, [fit, width, height, cellSet]);
  const fineCells = () => [...fineRef.current.values()].filter((v): v is FinePaths => v !== "loading");

  // After a crisp redraw the CSS stand-in transform comes off
  // labels=false leaves the SVG labels moved until React has drawn them at the new zoom (no one-frame jump)
  const resetCss = (labels = true) => {
    for (const el of [baseRef.current, pulseRef.current]) if (el) el.style.transform = "none";
    if (labels && labelsRef.current) labelsRef.current.style.transform = "none";
  };
  useLayoutEffect(() => { if (labelsRef.current) labelsRef.current.style.transform = "none"; }, [settledZ]);

  // ── base canvas ──
  const drawBase = useCallback((t: d3.ZoomTransform) => {
    const c = baseRef.current;
    if (!c || !paths || !img) return;
    const ctx = sizeCanvas(c, width, height);
    ctx.fillStyle = recipe.tint ? (theme === "light" ? "#dbe7ed" : "#0a1620") : inks.sea;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath(); ctx.rect(5, 5, width - 10, height - 10); ctx.clip();
    ctx.transform(t.k, 0, 0, t.k, t.x, t.y);
    const px = 1 / t.k;   // one screen pixel in base units: strokes keep their screen width
    if (recipe.tint && images) {
      // the sea tint everywhere, then the land tint inside the OSM coast
      ctx.drawImage(theme === "light" ? images.ts : images.ds, img.x, img.y, img.width, img.height);
      ctx.save(); ctx.clip(paths.land);
      ctx.drawImage(theme === "light" ? images.tl : images.dl, img.x, img.y, img.width, img.height);
      ctx.restore();
    }
    if (recipe.land) { ctx.fillStyle = inks.paper; ctx.fill(paths.land); }
    if (recipe.shade > 0 && images) {
      ctx.globalAlpha = recipe.shade * (theme === "dark" ? 0.9 : 1);
      ctx.drawImage(images.sh, img.x, img.y, img.width, img.height);
      ctx.globalAlpha = recipe.shade * (theme === "dark" ? 0.35 : 0.9);
      ctx.drawImage(images.li, img.x, img.y, img.width, img.height);
      ctx.globalAlpha = 1;
    }
    // Built-up areas (Natural Earth): a ground tone of ink with a thin edge, under the water
    ctx.fillStyle = inks.ink; ctx.globalAlpha = theme === "dark" ? 0.16 : 0.11; ctx.fill(paths.urban);
    ctx.strokeStyle = inks.mute; ctx.globalAlpha = 0.7; ctx.lineWidth = 0.5 * px; ctx.stroke(paths.urban);
    ctx.globalAlpha = 1;
    if (recipe.basins) {
      // four tones, one per main basin, so neighbouring main basins always differ
      ctx.strokeStyle = inks.mute; ctx.lineWidth = 0.5 * px; ctx.fillStyle = inks.ink;
      for (const b of paths.basins) {
        ctx.globalAlpha = [0.025, 0.065, 0.105, 0.145][b.tone % 4]; ctx.fill(b.path);
        ctx.globalAlpha = 0.6; ctx.stroke(b.path);
      }
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = inks.waterEdge; ctx.lineWidth = 0.6 * px; ctx.stroke(paths.land);
    // Rivers without a donor gauge: mean-flow width, a little fainter than the pulsing ones. Drawn opaque on their
    // own layer and composited once, so overlapping reaches do not darken where they join.
    const zw = Math.min(1.6, Math.sqrt(t.k)) * (baseKey === "rivers" ? 1.25 : 1);
    const off = (offRef.current ??= document.createElement("canvas"));
    const octx = sizeCanvas(off, width, height);
    octx.clearRect(0, 0, width, height);
    octx.transform(t.k, 0, 0, t.k, t.x, t.y);
    octx.lineCap = "round"; octx.lineJoin = "round"; octx.strokeStyle = inks.river;
    for (const r of paths.rivers) {
      if (r.tier !== 0 && t.k < recipe.riverDetailFrom) continue;
      octx.lineWidth = RIVER_WIDTH[r.cls] * zw * px;
      octx.stroke(r.path);
    }
    if (t.k >= FINE_K + (baseKey === "watersheds" ? 1 : 0)) {
      for (const cell of fineCells()) for (const r of cell.st) {
        octx.lineWidth = RIVER_WIDTH[r.cls] * 0.85 * zw * px;
        octx.stroke(r.path);
      }
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = recipe.rivers * 0.7;
    ctx.drawImage(off, 0, 0);
    ctx.restore();
    ctx.globalAlpha = 1;
    // Lakes over the rivers that run through them
    ctx.fillStyle = inks.water; ctx.fill(paths.lakes);
    ctx.strokeStyle = inks.waterEdge; ctx.lineWidth = 0.5 * px; ctx.stroke(paths.lakes);
    if (recipe.divides) {
      ctx.strokeStyle = inks.divide; ctx.globalAlpha = 0.85; ctx.lineWidth = 1.6 * px;
      ctx.setLineDash([7 * px, 2 * px, 1.5 * px, 2 * px]); ctx.stroke(paths.divides); ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = inks.mute; ctx.lineWidth = 0.7 * px; ctx.setLineDash([1 * px, 2.5 * px]); ctx.stroke(paths.state);
    ctx.strokeStyle = inks.ink; ctx.globalAlpha = 0.7; ctx.lineWidth = 0.9 * px;
    ctx.setLineDash([5 * px, 2.5 * px, 1 * px, 2.5 * px]); ctx.stroke(paths.country);
    ctx.restore();
  }, [paths, img, width, height, recipe, theme, inks, images, baseKey, fineVer]); // eslint-disable-line react-hooks/exhaustive-deps -- fineVer: redraw when a cell arrives

  // ── animation state: per-gauge radius and per-gauge flow ratio (for the pulse), eased between days ──
  const anim = useRef({ fromR: new Float32Array(0), toR: new Float32Array(0), fromQ: new Map<string, number>(), toQ: new Map<string, number>(), t: 1, raf: 0 });
  const ratioOf = useCallback((g: Gauge | undefined, i: number) => {
    if (!g || flowMode === "mean" || !g.maf) return 1;
    const q = g.q[i];
    return q === null ? 1 : Math.max(0.05, q / g.maf);
  }, [flowMode]);

  const hoverKey = useRef<string | null>(null);
  const state = useRef({ day, mode, inks, selected, pts, width, height, paths, recipe, baseKey, basin, info: base.basinInfo });
  state.current = { day, mode, inks, selected, pts, width, height, paths, recipe, baseKey, basin, info: base.basinInfo };

  const drawPulse = useCallback((t: d3.ZoomTransform) => {
    const c = pulseRef.current, s = state.current;
    if (!c || !s.paths) return;
    const ctx = sizeCanvas(c, s.width, s.height);
    ctx.clearRect(0, 0, s.width, s.height);
    // Rivers on their own layer, composited at the recipe's strength (joins do not darken), then lakes over them
    const off = (offPulseRef.current ??= document.createElement("canvas"));
    const octx = sizeCanvas(off, s.width, s.height);
    octx.clearRect(0, 0, s.width, s.height);
    octx.transform(t.k, 0, 0, t.k, t.x, t.y);
    const px = 1 / t.k, a = anim.current, e = d3.easeCubicOut(a.t);
    const zw = Math.min(1.6, Math.sqrt(t.k)) * (s.baseKey === "rivers" ? 1.25 : 1);
    const ratioAt = (g: string) => {
      const q0 = a.fromQ.get(g) ?? 1, q1 = a.toQ.get(g) ?? 1;
      return Math.exp(Math.log(q0) + (Math.log(q1) - Math.log(q0)) * e);   // eased in log flow
    };
    octx.lineCap = "round"; octx.lineJoin = "round"; octx.strokeStyle = s.inks.river;
    for (const r of s.paths.pulse) {
      const ratio = ratioAt(r.g);
      // small reaches appear at full view once they run at 1.5x their mean or more (the Coldwater, the Coquihalla)
      if (r.tier !== 0 && t.k < s.recipe.riverDetailFrom && ratio < 1.5) continue;
      octx.lineWidth = pulseWidth(r.dis, ratio) * zw * px;
      octx.stroke(r.path);
    }
    if (t.k >= FINE_K + (s.baseKey === "watersheds" ? 1 : 0)) {
      for (const cell of fineCells()) for (const r of cell.pu) {
        octx.lineWidth = pulseWidth(r.dis, ratioAt(r.g)) * zw * px;
        octx.stroke(r.path);
      }
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(5, 5, s.width - 10, s.height - 10); ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = s.recipe.rivers;
    ctx.drawImage(off, 0, 0);
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.rect(5, 5, s.width - 10, s.height - 10); ctx.clip();
    ctx.transform(t.k, 0, 0, t.k, t.x, t.y);
    ctx.fillStyle = s.inks.water; ctx.fill(s.paths.lakes);
    ctx.strokeStyle = s.inks.waterEdge; ctx.lineWidth = 0.5 * px; ctx.stroke(s.paths.lakes);
    ctx.restore();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- reads everything through state.current

  const drawData = useCallback(() => {
    const c = dataRef.current, s = state.current;
    if (!c || !s.pts.length) return;
    const ctx = sizeCanvas(c, s.width, s.height);
    ctx.clearRect(0, 0, s.width, s.height);
    ctx.save();
    ctx.beginPath(); ctx.rect(5, 5, s.width - 10, s.height - 10); ctx.clip();
    const z = liveZ.current, a = anim.current, e = d3.easeCubicOut(a.t), n = s.pts.length;
    // The basin under the pointer (or chosen) on the watersheds map, with the main basin it belongs to
    if (s.basin !== null && s.paths && s.baseKey === "watersheds") {
      const bp = s.paths.basinById.get(s.basin), info = s.info.basins[String(s.basin)];
      const mp = info ? s.paths.majors.get(info.p) : undefined;
      ctx.save();
      ctx.transform(z.k, 0, 0, z.k, z.x, z.y);
      if (mp) { ctx.strokeStyle = s.inks.ink; ctx.lineWidth = 1.4 / z.k; ctx.setLineDash([5 / z.k, 3 / z.k]); ctx.globalAlpha = 0.8; ctx.stroke(mp); }
      if (bp) {
        ctx.setLineDash([]); ctx.globalAlpha = 0.12; ctx.fillStyle = s.inks.amber; ctx.fill(bp);
        ctx.globalAlpha = 1; ctx.strokeStyle = s.inks.amber; ctx.lineWidth = 2.4 / z.k; ctx.stroke(bp);
      }
      ctx.restore();
    }
    const order = d3.range(n).sort((i, j) => (a.toR[i] ?? 0) - (a.toR[j] ?? 0));   // biggest on top
    for (const i of order) {
      const it = s.pts[i];
      const x = it.bx * z.k + z.x, y = it.by * z.k + z.y;
      if (x < -12 || y < -12 || x > s.width + 12 || y > s.height + 12) continue;
      const l = lookOf(it.g, s.day, s.mode, s.inks);
      const r = (a.fromR.length === n ? a.fromR[i] + (a.toR[i] - a.fromR[i]) * e : l.r) * (s.selected === it.k ? 1.4 : hoverKey.current === it.k ? 1.15 : 1);
      const pk = recentPeak(it.g, s.day, s.mode, s.inks);
      if (pk.r > l.r + 0.6) {   // fading high-water ring: where the gauge stood one or two days ago
        ctx.beginPath(); ctx.arc(x, y, pk.r, 0, Math.PI * 2);
        ctx.strokeStyle = s.inks.amber; ctx.globalAlpha = pk.ago === 1 ? 0.45 : 0.2; ctx.lineWidth = 0.9; ctx.stroke();
      }
      if (l.ring) {   // high against normal but not rising: already up before the week began
        ctx.beginPath(); ctx.arc(x, y, 4.4, 0, Math.PI * 2);
        ctx.strokeStyle = l.ring; ctx.globalAlpha = 0.95; ctx.lineWidth = 1.1; ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      if (l.fill) { ctx.fillStyle = l.fill; ctx.globalAlpha = l.alpha; ctx.fill(); }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = l.stroke; ctx.lineWidth = l.sw;
      ctx.stroke();
    }
    // The chosen gauge (and the one under the pointer): a halo and an ink ring, and its name
    for (const k of [hoverKey.current, s.selected]) {
      const it = k ? s.pts.find((p) => p.k === k) : undefined;
      if (!it) continue;
      const x = it.bx * z.k + z.x, y = it.by * z.k + z.y, r = lookOf(it.g, s.day, s.mode, s.inks).r * (k === s.selected ? 1.4 : 1.15) + 2.5;
      const chosen = k === s.selected;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = s.inks.paper; ctx.lineWidth = chosen ? 4.5 : 3; ctx.globalAlpha = 0.9; ctx.stroke();
      ctx.strokeStyle = s.inks.ink; ctx.lineWidth = chosen ? 2 : 1.2; ctx.globalAlpha = 1; ctx.stroke();
      ctx.font = `${chosen ? 600 : 400} ${chosen ? 13 : 12}px Newsreader, Georgia, serif`;
      const name = it.g.name.replace(/, WA$/, "");
      // right of the dot, else left, else centred under it, kept inside the frame
      const nw = ctx.measureText(name).width;
      const right = x + r + 4 + nw < s.width - 12, left = x - r - 4 - nw > 12;
      const below = !right && !left;
      ctx.textAlign = right ? "left" : left ? "right" : "center";
      const tx = right ? x + r + 4 : left ? x - r - 4 : Math.min(s.width - 12 - nw / 2, Math.max(12 + nw / 2, x));
      const ty = below ? y + r + 14 : y + 4;
      if (chosen) {   // a paper tab, so the name reads over the map's own labels
        const x0 = right ? tx - 3 : left ? tx - nw - 3 : tx - nw / 2 - 3;
        ctx.fillStyle = s.inks.paper; ctx.globalAlpha = 0.92;
        ctx.fillRect(x0, ty - 13, nw + 6, 17);
        ctx.globalAlpha = 1; ctx.strokeStyle = s.inks.ink; ctx.lineWidth = 0.6;
        ctx.strokeRect(x0, ty - 13, nw + 6, 17);
      } else {
        ctx.lineJoin = "round"; ctx.strokeStyle = s.inks.halo; ctx.lineWidth = 4; ctx.strokeText(name, tx, ty);
      }
      ctx.fillStyle = s.inks.ink; ctx.fillText(name, tx, ty);
    }
    ctx.restore();
  }, []);

  // Redraw the base when its inputs change
  useEffect(() => { drawBase(liveZ.current); drawnZ.current = liveZ.current; resetCss(); drawPulse(liveZ.current); drawData(); }, [drawBase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { drawData(); }, [basin, drawData]);

  // Day, mode or selection change: ease from where the marks are to where they should be
  useEffect(() => {
    const a = anim.current, n = pts.length;
    if (!n) return;
    const fresh = a.toR.length !== n;
    const cur = (i: number) => (fresh ? lookOf(pts[i].g, day, mode, inks).r : a.fromR[i] + (a.toR[i] - a.fromR[i]) * d3.easeCubicOut(a.t));
    const curQ = new Map<string, number>();
    for (const [k, v] of a.toQ) {
      const f = a.fromQ.get(k) ?? v;
      curQ.set(k, Math.exp(Math.log(f) + (Math.log(v) - Math.log(f)) * d3.easeCubicOut(a.t)));
    }
    const fromR = new Float32Array(n), toR = new Float32Array(n);
    for (let i = 0; i < n; i++) { fromR[i] = cur(i); toR[i] = lookOf(pts[i].g, day, mode, inks).r; }
    const toQ = new Map<string, number>();
    for (const it of pts) toQ.set(it.k, ratioOf(it.g, day));   // every gauge: small ones drive fine reaches
    a.fromR = fromR; a.toR = toR; a.fromQ = fresh || !curQ.size ? toQ : curQ; a.toQ = toQ;
    cancelAnimationFrame(a.raf);
    if (fresh || reduced()) { a.t = 1; drawPulse(drawnZ.current); drawData(); return; }
    const t0 = performance.now();
    const tick = (now: number) => {
      a.t = Math.min(1, (now - t0) / EASE_MS);
      drawPulse(drawnZ.current); drawData();
      if (a.t < 1) a.raf = requestAnimationFrame(tick);
    };
    a.t = 0;
    a.raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(a.raf);
  }, [day, mode, inks, selected, pts, ratioOf, drawPulse, drawData]);

  // Zoom: the canvases and labels follow by CSS during the gesture; a crisp redraw when it settles.
  const fullRef = useRef(full);
  fullRef.current = full;
  const viewRef = useRef(onView);
  viewRef.current = onView;
  const draws = useRef({ drawBase, drawPulse, drawData, ensureFine });
  draws.current = { drawBase, drawPulse, drawData, ensureFine };
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !fit || !img) return;
    let timer = 0, raf = 0;
    const settle = () => {
      clearTimeout(timer);
      const z = liveZ.current;
      draws.current.drawBase(z); draws.current.drawPulse(z);
      drawnZ.current = z; resetCss(false); draws.current.drawData();
      draws.current.ensureFine(z);
      setSettledZ(z);   // the labels' transform is cleared after React commits their new positions (below)
      const c = fit.p.invert?.([(width / 2 - z.x) / z.k, (height / 2 - z.y) / z.k]);
      if (c) viewRef.current?.([+c[0].toFixed(3), +c[1].toFixed(3), +z.k.toFixed(2)]);
    };
    const zoom = d3.zoom<HTMLDivElement, unknown>()
      .scaleExtent([1, 10])
      .translateExtent([[Math.min(img.x, 0), Math.min(img.y, 0)], [Math.max(img.x + img.width, width), Math.max(img.y + img.height, height)]])
      // On the page a plain wheel scrolls and one finger scrolls; full screen takes every gesture.
      .filter((e: Event) => {
        if (e.type === "wheel") return fullRef.current || (e as WheelEvent).ctrlKey || (e as WheelEvent).metaKey;
        if (e.type.startsWith("touch")) return fullRef.current || (e as TouchEvent).touches.length >= 2;
        return !(e as MouseEvent).button;
      })
      .on("zoom", (e: d3.D3ZoomEvent<HTMLDivElement, unknown>) => {
        const z = e.transform, d = drawnZ.current, s = z.k / d.k;
        const css = `translate(${z.x - d.x * s}px,${z.y - d.y * s}px) scale(${s})`;
        liveZ.current = z;
        for (const c of [baseRef.current, pulseRef.current]) if (c) c.style.transform = css;
        if (labelsRef.current) labelsRef.current.style.transform = css;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; draws.current.drawData(); });
        clearTimeout(timer);
        timer = window.setTimeout(settle, 120);
      })
      .on("end", settle);
    const first = zoomRef.current === null;
    zoomRef.current = zoom;
    d3.select(el).call(zoom).on("dblclick.zoom", null);
    if (first && initialAt) {
      const xy = fit.p([initialAt[0], initialAt[1]]);
      const k = Math.min(10, Math.max(1, initialAt[2]));
      if (xy) d3.select(el).call(zoom.transform, d3.zoomIdentity.translate(width / 2 - k * xy[0], height / 2 - k * xy[1]).scale(k));
    } else if (!first) {
      d3.select(el).call(zoom.transform, liveZ.current);
    }
    return () => { clearTimeout(timer); cancelAnimationFrame(raf); d3.select(el).on(".zoom", null); };
  }, [fit, img, width, height]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = rootRef.current, zoom = zoomRef.current;
    if (!el || !zoom || zoomCmd.n === 0) return;
    const sel = d3.select(el).transition().duration(reduced() ? 0 : 450);
    if (zoomCmd.kind === "reset") sel.call(zoom.transform, d3.zoomIdentity);
    else if (zoomCmd.kind === "to" && zoomCmd.at && fit) {
      // centre on a gauge picked from the list, at 3x unless already closer
      const xy = fit.p(zoomCmd.at);
      if (!xy) return;
      const k = Math.max(3, liveZ.current.k);
      sel.call(zoom.transform, d3.zoomIdentity.translate(width / 2 - xy[0] * k, height / 2 - xy[1] * k).scale(k));
    }
    else sel.call(zoom.scaleBy, zoomCmd.kind === "in" ? 1.6 : 1 / 1.6);
  }, [zoomCmd]); // eslint-disable-line react-hooks/exhaustive-deps -- once per command, not on resize

  // Pointing: nearest gauge within 12 px
  const nearest = useCallback((cx: number, cy: number) => {
    const el = rootRef.current;
    if (!el) return null;
    const b = el.getBoundingClientRect(), mx = cx - b.left, my = cy - b.top, z = liveZ.current;
    let best: { g: Gauge; x: number; y: number; d: number } | null = null;
    for (const it of pts) {
      const x = it.bx * z.k + z.x, y = it.by * z.k + z.y, d = (x - mx) ** 2 + (y - my) ** 2;
      if (d <= 144 && (!best || d < best.d)) best = { g: it.g, x, y, d };
    }
    return best;
  }, [pts]);
  // Watersheds map: the basin under a screen point (d3.geoContains on the level 6 polygons)
  const basinAt = useCallback((cx: number, cy: number) => {
    const el = rootRef.current;
    if (!el || !fit?.p.invert) return null;
    const b = el.getBoundingClientRect(), z = liveZ.current;
    const ll = fit.p.invert([(cx - b.left - z.x) / z.k, (cy - b.top - z.y) / z.k]);
    if (!ll) return null;
    const f = base.basins.features.find((x) => d3.geoContains(x, ll));
    return f ? f.properties.id : null;
  }, [fit, base.basins]);
  const hoverBasin = useRef<number | null>(null);

  const total = gauges.filter((g) => g.q[day] !== null).length;
  const caption = useMemo(() => {
    if (mode === "rise") {
      const n = gauges.filter((g) => isRise(g, day)).length;
      return { date: longDate(start, day), line: `${n} of ${total} rising`, dot: inks.amber };
    }
    const withBase = gauges.filter((g) => g.pc[day] !== null);
    const n = withBase.filter((g) => (g.pc[day] as number) >= 95).length;
    return { date: longDate(start, day), line: `${n} of ${withBase.length} at the 95th pct+`, dot: inks.amber };
  }, [gauges, day, mode, start, total, inks]);

  if (!width || !height || !fit) return null;
  const label = `Map of ${total} river gauges in British Columbia and Washington on ${caption.date}: ${caption.line}`;
  return (
    <div ref={rootRef} role="img" aria-label={label}
      style={{ position: "relative", width, height, overflow: "hidden", touchAction: full ? "none" : "pan-y", cursor: "grab", userSelect: "none" }}
      onPointerMove={(e) => {
        if (e.buttons) return;   // dragging
        const h = nearest(e.clientX, e.clientY), id = h ? key(h.g) : null;
        if (id !== hoverKey.current) {
          hoverKey.current = id;
          onHover(h ? { g: h.g, x: h.x, y: h.y } : null);
          drawData();
        }
        const bid = !h && baseKey === "watersheds" ? basinAt(e.clientX, e.clientY) : null;
        if (bid !== hoverBasin.current) { hoverBasin.current = bid; onBasin?.(bid, false); }
        if (rootRef.current) rootRef.current.style.cursor = h || bid !== null ? "pointer" : "grab";
      }}
      onPointerLeave={() => {
        hoverKey.current = null; onHover(null); drawData();
        if (hoverBasin.current !== null) { hoverBasin.current = null; onBasin?.(null, false); }
      }}
      onClick={(e) => {
        const h = nearest(e.clientX, e.clientY);
        if (h || baseKey !== "watersheds") { onSelect(!h ? null : selected === key(h.g) ? null : h.g); return; }
        onSelect(null);
        onBasin?.(basinAt(e.clientX, e.clientY), true);
      }}>
      {[baseRef, pulseRef, dataRef].map((r, i) => (
        <canvas key={i} ref={r} style={{ position: "absolute", inset: 0, width, height, transformOrigin: "0 0", pointerEvents: "none" }} />
      ))}
      <Overlay width={width} height={height} base={base} fit={fit} z={settledZ} baseKey={baseKey} theme={theme}
        labelsRef={labelsRef} caption={caption} cartouche={p.furniture?.cartouche ?? true} full={full} />
    </div>
  );
};

export const ResponsiveHydroMap = React.memo((props: Omit<Props, "width" | "height">) => {
  const ref = useRef<HTMLDivElement>(null);
  const size = useDimensions(ref);
  return (
    <div ref={ref} style={{ width: "100%", height: "100%" }}>
      <HydroMap width={size.width} height={size.height} {...props} />
    </div>
  );
});
