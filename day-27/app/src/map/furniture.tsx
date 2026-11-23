import React, { useMemo } from "react";
// Map furniture in the site's line language (the shared style in shared/R/map_furniture.R): the compass is the
// calendar's day-6 tile (a ring, an amber north half, an outlined south half, an "N"), and the scale bar is a
// ticked line at 0, 1/4, 1/2 and 1 of a round length. Memoised so a day change does not redraw them
// (edge ticks are computed once per view).
import * as d3 from "d3";
import type { Inks } from "@/map/palette";

type Project = (p: [number, number]) => [number, number] | null;
type Invert = (p: [number, number]) => [number, number] | null;

export const trueNorth = (at: [number, number], project: Project, invert: Invert) => {
  const ll = invert(at);
  if (!ll) return 0;
  const a = project(ll), b = project([ll[0], ll[1] + 0.01]);
  if (!a || !b) return 0;
  return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI;
};

export const Compass = React.memo(({ x, y, angle, size, inks }: { x: number; y: number; angle: number; size: number; inks: Inks }) => {
  const u = size / 24;
  return (
    <g transform={`translate(${x},${y}) rotate(${angle}) scale(${u}) translate(-12,-12)`} aria-label={`North arrow, true north ${angle.toFixed(1)} degrees from page up`}>
      <circle cx={12} cy={12} r={9} fill="none" stroke={inks.mute} strokeWidth={0.9 / u} />
      <path d="M12 5 L14 12 L10 12 Z" fill={inks.amber} stroke={inks.amber} strokeWidth={0.5 / u} strokeLinejoin="round" />
      <path d="M14 12 L12 19 L10 12 L14 12" fill="none" stroke={inks.ink} strokeWidth={0.9 / u} strokeLinejoin="round" />
      <circle cx={12} cy={12} r={0.7} fill={inks.ink} />
      <text x={12} y={-0.6} textAnchor="middle" fontSize={5.6} fontFamily="IBM Plex Mono, monospace" fill={inks.ink}>N</text>
    </g>
  );
});

const niceKm = (mPerPx: number, maxPx: number) => {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  return steps.filter((s) => (s * 1000) / mPerPx <= maxPx).pop() ?? 0.1;
};

export const metresPerPx = (at: [number, number], invert: Invert, R: number) => {
  const a = invert([at[0] - 20, at[1]]), b = invert([at[0] + 20, at[1]]);
  return a && b ? (d3.geoDistance(a, b) * R) / 40 : 0;
};

export const ScaleBar = React.memo(({ x, y, mPerPx, maxPx, inks, ends = false }: { x: number; y: number; mPerPx: number; maxPx: number; inks: Inks; ends?: boolean }) => {
  if (!mPerPx) return null;
  const km = niceKm(mPerPx, maxPx);
  const len = (km * 1000) / mPerPx;
  const marks = [0, 0.25, 0.5, 1];
  return (
    <g transform={`translate(${x},${y})`} fontFamily="IBM Plex Mono, monospace" fontSize={10} aria-label={`Scale bar, ${km} km`}>
      <line x1={0} x2={len} stroke={inks.ink} strokeWidth={1.1} strokeLinecap="round" />
      {marks.map((m) => {
        const v = km * m;
        return (
          <g key={m} transform={`translate(${len * m},0)`}>
            <line y2={-5} stroke={inks.ink} strokeWidth={0.9} strokeLinecap="round" />
            {Number.isInteger(v) && (!ends || m === 0 || m === 1) && <text y={13} textAnchor="middle" fill={inks.mute} className="halo">{v}</text>}
          </g>
        );
      })}
      <text x={len + String(km).length * 3.2 + 6} y={13} fill={inks.mute} className="halo">km</text>
    </g>
  );
});

// Graticule ticks on the neatline: walk each edge, find where whole degrees cross it, tick and label them.
// Walking the edge (not drawing the graticule and clipping) keeps the ticks right under any zoom or pan.
// 48 samples per edge, crossings interpolated between them (under 0.2 px off; 10x fewer inversions).
export type Tick = { x: number; y: number; side: "top" | "bottom" | "left" | "right"; label: string };
export const edgeTicks = (w: number, h: number, invert: Invert, step = 1): Tick[] => {
  const out: Tick[] = [];
  const N = 48;
  const walk = (side: Tick["side"], ptAt: (t: number) => [number, number], key: 0 | 1) => {
    let prevV: number | null = null;
    let prevPt: [number, number] | null = null;
    for (let i = 0; i <= N; i++) {
      const p = ptAt(i / N);
      const ll = invert(p);
      if (!ll) { prevV = null; prevPt = null; continue; }
      const v = ll[key] / step;
      if (prevV !== null && prevPt !== null) {
        const lo = Math.ceil(Math.min(prevV, v));
        const hi = Math.floor(Math.max(prevV, v));
        for (let k = lo; k <= hi; k++) {
          if (k === prevV) continue;
          const frac = (k - prevV) / (v - prevV);
          const x = prevPt[0] + (p[0] - prevPt[0]) * frac;
          const y = prevPt[1] + (p[1] - prevPt[1]) * frac;
          const deg = k * step;
          const hemi = key === 0 ? (deg < 0 ? "W" : "E") : deg < 0 ? "S" : "N";
          out.push({ x, y, side, label: `${Math.abs(deg)}°${hemi}` });
        }
      }
      prevV = v;
      prevPt = p;
    }
  };
  walk("top", (t) => [t * w, 0], 0);
  walk("bottom", (t) => [t * w, h], 0);
  walk("left", (t) => [0, t * h], 1);
  walk("right", (t) => [w, t * h], 1);
  return out;
};

export type Box = [number, number, number, number];
const inBox = (x: number, y: number, boxes: Box[]) => boxes.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);

export const Neatline = React.memo(({ w, h, ticks, inks, avoid = [] }: { w: number; h: number; ticks: Tick[]; inks: Inks; avoid?: Box[] }) => (
  <g pointerEvents="none" fontFamily="IBM Plex Mono, monospace" fontSize={9.5}>
    <rect x={0.5} y={0.5} width={w - 1} height={h - 1} fill="none" stroke={inks.ink} strokeWidth={1} />
    <rect x={4.5} y={4.5} width={w - 9} height={h - 9} fill="none" stroke={inks.ink} strokeWidth={0.4} />
    {ticks.filter((t) => (t.side === "top" || t.side === "bottom" ? t.x > 28 && t.x < w - 28 : t.y > 28 && t.y < h - 28)
      && !inBox(t.x, t.y, avoid)).map((t, i) => {
      const inward = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] }[t.side];
      const lab = { top: [0, 15], bottom: [0, -9], left: [8, 3], right: [-8, 3] }[t.side];
      return (
        <g key={i}>
          <line x1={t.x} y1={t.y} x2={t.x + inward[0] * 8} y2={t.y + inward[1] * 8} stroke={inks.ink} strokeWidth={0.8} />
          <text x={t.x + lab[0]} y={t.y + lab[1]} fill={inks.mute} className="halo"
            textAnchor={t.side === "left" ? "start" : t.side === "right" ? "end" : "middle"}>{t.label}</text>
        </g>
      );
    })}
  </g>
));

// Memoized Locator: Sphere, graticule, and 110m world path computed ONCE per (x, y, r, world); only view polygon updates.
export const Locator = React.memo(({ x, y, r, world, view, inks }: {
  x: number; y: number; r: number; world: GeoJSON.FeatureCollection | GeoJSON.Feature;
  view: GeoJSON.Polygon | null; inks: Inks;
}) => {
  const staticPaths = useMemo(() => {
    const proj = d3.geoOrthographic().rotate([118, -42]).scale(r).translate([x, y]).clipAngle(90);
    const path = d3.geoPath(proj);
    return {
      path,
      sphere: path({ type: "Sphere" }) ?? "",
      grat: path(d3.geoGraticule10()) ?? "",
      land: path(world) ?? "",
    };
  }, [x, y, r, world]);

  const viewD = useMemo(() => (view ? staticPaths.path(view) ?? "" : ""), [staticPaths, view]);

  return (
    <g pointerEvents="none" aria-label="Locator globe">
      <circle cx={x} cy={y} r={r + 2.5} fill={inks.paper} opacity={0.92} />
      <path d={staticPaths.sphere} fill={inks.sea} stroke={inks.mute} strokeWidth={0.6} />
      <path d={staticPaths.grat} fill="none" stroke={inks.line} strokeWidth={0.3} />
      <path d={staticPaths.land} fill={inks.mute} opacity={0.55} />
      {viewD && <path d={viewD} fill={inks.amber} fillOpacity={0.25} stroke={inks.amber} strokeWidth={1.1} />}
    </g>
  );
});
