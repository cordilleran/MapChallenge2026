import { useEffect, useState } from "react";
import * as d3 from "d3";
import { isRise, loadHourly, shortDate, type Gauge } from "@/data";
import type { Inks } from "@/map/palette";

// One gauge over the window: daily mean flow (line) against its 1991-2020 normal for the week (dashed), rises
// in amber, the chosen day marked. WA gauges add the hourly flow from USGS 15-minute data (thin line); BC
// gauges add the 2021 instantaneous peak from HYDAT, where it fell in the window (a tick with its time).

const fmt = (q: number) => (q >= 100 ? d3.format(",.0f")(q) : q >= 10 ? q.toFixed(1) : q.toFixed(2));
const ord = (p: number) => (p >= 101 ? "above its 1991–2020 maximum for the week" : `${p}${p % 10 === 1 && p !== 11 ? "st" : p % 10 === 2 && p !== 12 ? "nd" : p % 10 === 3 && p !== 13 ? "rd" : "th"} percentile for the week`);

export const GaugeCard = ({ g, day, start, inks, onClose }: { g: Gauge; day: number; start: string; inks: Inks; onClose?: () => void }) => {
  const [hourly, setHourly] = useState<(number | null)[] | null>(null);
  useEffect(() => {
    let alive = true;
    setHourly(null);
    loadHourly(g)
      .then((h) => { if (alive) setHourly(h); })
      .catch(() => { console.warn("hourly series failed to load:", g.id); });   // the card keeps the daily line
    return () => { alive = false; };
  }, [g]);

  const n = g.q.length;
  const W = 264, H = 96, M = { l: 38, r: 6, t: 6, b: 16 };
  const normal = g.nq;   // stored, not drawn back from the rounded ratio, so it also shows on days with no flow
  const vals = [...g.q, ...normal, ...(hourly ?? []), g.ipk?.q ?? null].filter((v): v is number => v !== null && v > 0);
  const lo = d3.min(vals) ?? 1, hi = d3.max(vals) ?? 10;
  const x = d3.scaleLinear().domain([0, n]).range([M.l, W - M.r]);   // day i spans [i, i+1)
  const y = d3.scaleLog().domain([lo * 0.85, hi * 1.15]).range([H - M.b, M.t]).nice();
  const daily = d3.line<number | null>().defined((v) => v !== null && v > 0).x((_, i) => x(i + 0.5)).y((v) => y(v as number));
  const hr = d3.line<number | null>().defined((v) => v !== null && v > 0).x((_, k) => x(k / 24)).y((v) => y(v as number));
  const q = g.q[day], nm = g.norm[day], pc = g.pc[day], rs = g.rise[day];
  // Log-axis labels: powers of ten, with 2 and 5 between them only when the range is under two decades
  const [d0, d1] = y.domain();
  const decades = d3.range(Math.floor(Math.log10(d0)), Math.ceil(Math.log10(d1)) + 1).map((k) => 10 ** k);
  const ticks = (Math.log10(d1 / d0) < 2 ? decades.flatMap((t) => [t, 2 * t, 5 * t]) : decades).filter((t) => t >= d0 && t <= d1);

  return (
    <div className="rounded-sm border bg-background/95 p-3 text-sm shadow-sm" style={{ width: W + 24 }}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="leading-tight">{g.name}</div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {g.src === "BC" ? "WSC" : "USGS"} {g.id}{g.area ? ` · ${d3.format(",")(g.area)} km²` : ""}{g.reg ? " · regulated" : ""}
          </div>
        </div>
        {onClose && <button className="font-mono text-xs text-muted-foreground" onClick={onClose} aria-label="Close">✕</button>}
      </div>
      <svg width={W} height={H} className="mt-1" role="img" aria-label={`Daily flow at ${g.name}, November 1 to December 7, 2021, against its normal`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} stroke={inks.line} strokeWidth={0.5} />
            <text x={M.l - 3} y={y(t) + 3} fontSize={9} textAnchor="end" fill={inks.mute} fontFamily="IBM Plex Mono, monospace">{d3.format("~s")(t)}</text>
          </g>
        ))}
        <rect x={x(day)} y={M.t} width={x(1) - x(0)} height={H - M.b - M.t} fill={inks.ink} fillOpacity={0.07} />
        <path d={daily(normal) ?? ""} fill="none" stroke={inks.mute} strokeWidth={1} strokeDasharray="3 2" />
        {hourly && <path d={hr(hourly) ?? ""} fill="none" stroke={inks.river} strokeWidth={0.7} strokeOpacity={0.8} />}
        <path d={daily(g.q) ?? ""} fill="none" stroke={inks.river} strokeWidth={hourly ? 1.4 : 1.2} />
        {g.q.map((v, i) => v !== null && isRise(g, i) ? <circle key={i} cx={x(i + 0.5)} cy={y(v)} r={2.1} fill={inks.amber} /> : null)}
        {g.ipk && (
          <g transform={`translate(${x(g.ipk.day + (g.ipk.h + g.ipk.m / 60) / 24)},${y(g.ipk.q)})`}>
            <path d="M0 -4 L3 2 L-3 2 Z" fill={inks.ink} />
          </g>
        )}
        {[0, 14, 29, n - 1].map((i) => (
          <text key={i} x={x(i + 0.5)} y={H - 3} fontSize={9} textAnchor={i === n - 1 ? "end" : i === 0 ? "start" : "middle"} fill={inks.mute} fontFamily="IBM Plex Mono, monospace">{shortDate(start, i)}</text>
        ))}
      </svg>
      <div className="font-mono text-[11px] leading-snug text-muted-foreground">
        <div>{shortDate(start, day)}: {q === null ? "no data" : `${fmt(q)} m³/s`}{nm ? ` · ${nm.toFixed(1)}× normal` : ""}</div>
        {pc !== null && <div>{ord(pc)}</div>}
        {rs !== null && <div>{rs.toFixed(1)}× the median of the 7 days before{isRise(g, day) ? <span style={{ color: inks.amber }}> · rising</span> : ""}</div>}
        {g.ipk && <div>▲ instantaneous peak {fmt(g.ipk.q)} m³/s, {shortDate(start, g.ipk.day)} {String(g.ipk.h).padStart(2, "0")}:{String(g.ipk.m).padStart(2, "0")} PST</div>}
        {hourly && <div>thin line: hourly, from 15-minute data</div>}
        {g.base === "record" && <div>normal from the full record (under 10 years in 1991–2020)</div>}
        {!g.base && <div>no normal: under 10 years of record</div>}
      </div>
    </div>
  );
};
