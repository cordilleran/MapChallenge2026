import { useMemo, useRef } from "react";
import * as d3 from "d3";
import { useDimensions } from "@/hook/use-dimensions";
import { PC_CLASSES, RISE_STOPS, pcStyle, shortDate, type normalPerDay, type risesPerDay } from "@/data";
import type { Inks } from "@/map/palette";

// The two EDA strips under the map (and in the full-screen HUD), on one day axis:
//   rises    gauges rising each day (the Grid-2021 rule), stacked by how big the rise was
//   normal   the share of gauges in each class of the 1991-2020 percentile for that week, with the median
//            flow against normal as a line. It shows what the rises cannot: rivers that were already high.

type Props = {
  width: number; height: number; start: string; day: number; onDay: (i: number) => void; inks: Inks; compact?: boolean;
  rises: ReturnType<typeof risesPerDay>; normal: ReturnType<typeof normalPerDay>;
};

const mono = "IBM Plex Mono, monospace";

const Strips = ({ width, height, start, day, onDay, inks, compact, rises, normal }: Props) => {
  const fs = compact ? 10 : 12;
  const M = { top: compact ? 20 : 30, right: compact ? 34 : 44, bottom: compact ? 18 : 26, left: compact ? 34 : 44 };
  const gap = compact ? 26 : 38;
  const w = width - M.left - M.right;
  const h = (height - M.top - M.bottom - gap) / 2;
  const n = rises.length;

  const s = useMemo(() => {
    const x = d3.scaleBand<number>().domain(d3.range(n)).range([0, w]).paddingInner(0.12);
    const yR = d3.scaleLinear().domain([0, d3.max(rises, (d) => d.total) ?? 1]).nice().range([h, 0]);
    const yN = d3.scaleLinear().domain([0, 1]).range([h, 0]);
    const yM = d3.scaleLog().domain([0.5, Math.max(8, d3.max(normal, (d) => d.median ?? 1) ?? 8)]).range([h, 0]).clamp(true);
    return { x, yR, yN, yM };
  }, [n, w, h, rises, normal]);

  if (width < 80 || height < 60) return null;
  const riseFill = [inks.amberRamp[0], inks.amberRamp[1], inks.amberRamp[2]];
  // the map's class colours; the lowest class is drawn in the grid-line grey here, so the wide bars stay quiet
  const pcFill = PC_CLASSES.map((_, k) => (k === 0 ? inks.line : pcStyle(inks, k).fill));
  const pcOp = [0.9, 0.9, 0.85, 1, 1];
  const bw = s.x.bandwidth();
  const ticks = d3.range(n).filter((i) => {
    const d = new Date(`${start}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
    const k = d.getUTCDate();   // 1 Nov, every 5th (10th when compact), 1 Dec; not 30 Nov, which would touch 1 Dec
    return k === 1 || (k % (compact ? 10 : 5) === 0 && k !== 30);
  });
  const line = d3.line<{ i: number; median: number | null }>()
    .defined((d) => d.median !== null).x((d) => (s.x(d.i) ?? 0) + bw / 2).y((d) => s.yM(d.median as number));
  const pick = (e: React.PointerEvent<SVGRectElement>) => {
    const b = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - b.left) / b.width) * n)));
    if (i !== day) onDay(i);
  };

  return (
    <svg width={width} height={height} fontFamily={mono} role="img"
      aria-label="Two charts by day: gauges rising, stacked by size of rise; and the share of gauges in each percentile class against 1991 to 2020, with the median flow against normal">
      <g transform={`translate(${M.left},${M.top})`}>
        {/* rises */}
        <text x={-M.left} y={-fs - 2} fontSize={fs} fill={inks.mute}>{compact ? "gauges rising · pale 1.5–3×, mid 3–8×, dark 8×+" : "gauges rising (≥ 1.5 × the median of the 7 days before) · pale 1.5–3×, mid 3–8×, dark 8× or more"}</text>
        {s.yR.ticks(compact ? 2 : 3).map((t) => (
          <g key={t} transform={`translate(0,${s.yR(t)})`}>
            <line x2={w} stroke={inks.line} strokeOpacity={0.7} />
            <text x={-6} dy="0.32em" textAnchor="end" fontSize={fs} fill={inks.mute}>{t}</text>
          </g>
        ))}
        {rises.map((d) => {
          let y0 = h;
          return (
            <g key={d.i} opacity={d.i === day ? 1 : 0.72}>
              {d.steps.map((v, k) => {
                const y1 = y0 - (h - s.yR(v));
                const r = <rect key={k} x={s.x(d.i)} y={y1} width={bw} height={y0 - y1} fill={riseFill[k]} />;
                y0 = y1;
                return r;
              })}
            </g>
          );
        })}
        {/* flow against normal */}
        <g transform={`translate(0,${h + gap})`}>
          <text x={-M.left} y={-fs - 2} fontSize={fs} fill={inks.mute}>{compact ? "share by percentile of 1991–2020 · line: median gauge × normal" : "share of gauges by percentile of 1991–2020 flows for the week · line: the median gauge's flow × its normal"}</text>
          {normal.map((d) => {
            let y0 = h;
            return (
              <g key={d.i} opacity={d.i === day ? 1 : 0.72}>
                {d.cls.map((v, k) => {
                  const y1 = y0 - (h - s.yN(d.n ? v / d.n : 0));
                  const r = <rect key={k} x={s.x(d.i)} y={y1} width={bw} height={y0 - y1} fill={pcFill[k]} fillOpacity={pcOp[k]}
                    stroke={k === 4 && y0 > y1 ? inks.ink : undefined} strokeWidth={0.8} />;   // above the maximum: outlined, as on the map
                  y0 = y1;
                  return r;
                })}
              </g>
            );
          })}
          <path d={line(normal) ?? ""} fill="none" stroke={inks.ink} strokeWidth={1.3} />
          {[0, 0.5, 1].map((t) => (
            <text key={t} x={-6} y={s.yN(t)} dy="0.32em" textAnchor="end" fontSize={fs} fill={inks.mute}>{t * 100}%</text>
          ))}
          {[1, 2, 4, 8].map((t) => (
            <text key={t} x={w + 5} y={s.yM(t)} dy="0.32em" fontSize={fs} fill={inks.ink}>{t}×</text>
          ))}
          <g transform={`translate(0,${h})`}>
            {ticks.map((i) => (
              <text key={i} x={(s.x(i) ?? 0) + bw / 2} y={fs + 5} textAnchor="middle" fontSize={fs} fill={inks.mute}>{shortDate(start, i)}</text>
            ))}
          </g>
        </g>
        {/* the chosen day */}
        <rect x={(s.x(day) ?? 0) - 1.5} y={-2} width={bw + 3} height={2 * h + gap + 4} fill="none" stroke={inks.ink} strokeWidth={1} />
        <rect x={0} y={0} width={w} height={2 * h + gap} fill="transparent" style={{ cursor: "pointer" }}
          onPointerMove={pick} onPointerDown={pick}>
          <title>Point to choose a day</title>
        </rect>
      </g>
    </svg>
  );
};

export const ResponsiveStrips = (props: Omit<Props, "width" | "height">) => {
  const ref = useRef<HTMLDivElement>(null);
  const size = useDimensions(ref);
  return (
    <div ref={ref} style={{ width: "100%", height: "100%" }}>
      <Strips width={size.width} height={size.height} {...props} />
    </div>
  );
};

// Keys for the strips and the map, shared by the legend
export const RISE_KEY = RISE_STOPS;
export const PC_KEY = PC_CLASSES;
