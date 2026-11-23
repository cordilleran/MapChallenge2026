import type { Meta } from "@/map/basemap";
import { PC_CLASSES, RISE_STOPS, pcStyle, riseRadius, riseStep } from "@/data";
import type { FlowMode, Mode } from "@/map/HydroMap";
import { RIVER_WIDTH, pulseWidth, type BaseKey, type Inks, type Theme } from "@/map/palette";

const mono = "IBM Plex Mono, monospace";

// The key changes with the base map: every option shows the gauges and the rivers; relief adds the height
// ramp, watersheds the divide line.
// compact: the full-screen HUD's key (three narrower columns, same content)
export const Legend = ({ meta, baseKey, theme, inks, mode, flowMode, compact = false }: { meta: Meta; baseKey: BaseKey; theme: Theme; inks: Inks; mode: Mode; flowMode: FlowMode; compact?: boolean }) => {
  const land = meta.tints[theme].land.filter(([z]) => z <= 3600);
  const top = land[land.length - 1][0];
  const disLabels = ["< 10", "10", "30", "100", "300", "1,000+"];
  return (
    <div className={`grid gap-y-4 ${compact ? "gap-x-6 text-[12px] sm:grid-cols-2" : "gap-x-8 text-[13px] sm:grid-cols-3"}`}>
      <div>
        <div className="kicker mb-1">{mode === "rise" ? "Gauges: flow over the median of the 7 days before" : "Gauges: flow against 1991–2020"}</div>
        {mode === "rise" ? (
          <svg width={250} height={96} fontFamily={mono} fontSize={11}>
            {RISE_STOPS.map((r, k) => (
              <g key={r} transform={`translate(${10 + k * 30},14)`}>
                <circle r={riseRadius(r)} fill={inks.amberRamp[riseStep(r)]} fillOpacity={0.9} stroke={inks.paper} strokeWidth={0.7} />
                <text y={22} textAnchor="middle" fill={inks.mute} fontSize={10}>{r}×{k === 3 ? "+" : ""}</text>
              </g>
            ))}
            <text x={128} y={18} fill={inks.ink}>rising: ≥ 1.5×</text>
            <circle cx={10} cy={56} r={3} fill={inks.calm} fillOpacity={0.6} />
            <circle cx={10} cy={56} r={4.4} fill="none" stroke={inks.amber} strokeWidth={1.1} />
            <text x={22} y={60} fill={inks.ink}>not rising, already ≥ 95th pct</text>
            <circle cx={10} cy={76} r={3} fill={inks.calm} fillOpacity={0.6} />
            <text x={22} y={80} fill={inks.ink}>not rising</text>
            <circle cx={150} cy={76} r={2.8} fill="none" stroke={inks.mute} strokeWidth={0.9} />
            <text x={160} y={80} fill={inks.ink}>no data</text>
          </svg>
        ) : (
          <svg width={250} height={113} fontFamily={mono} fontSize={11}>
            {PC_CLASSES.map((c, k) => {
              const st = pcStyle(inks, k);
              return (
                <g key={c.label} transform={`translate(10,${8 + k * 17})`}>
                  <circle r={st.r} fill={st.fill} fillOpacity={st.alpha} stroke={st.stroke} strokeWidth={st.sw} />
                  <text x={12} y={4} fill={inks.ink}>{c.label}{k > 0 && k < 4 ? " percentile" : ""}</text>
                </g>
              );
            })}
            <g transform={`translate(10,${8 + 5 * 17})`}>
              <circle r={2.8} fill="none" stroke={inks.mute} strokeWidth={0.9} />
              <text x={12} y={4} fill={inks.ink}>no flow or no normal</text>
            </g>
          </svg>
        )}
        <p className="text-[12px] text-muted-foreground">A faint ring: where the dot stood a day or two before. A dark ring and a name: the gauge you chose.</p>
      </div>
      <div>
        <div className="kicker mb-1">{flowMode === "today" ? "Rivers, flow that day (m³/s)" : "Rivers, mean flow (m³/s)"}</div>
        <svg width={220} height={58} fontFamily={mono} fontSize={10}>
          {RIVER_WIDTH.map((w, i) => (
            <g key={i} transform={`translate(${i * 36},0)`}>
              <path d={`M2 ${22 - i * 2} q 8 -6 16 0 t 14 0`} fill="none" stroke={inks.river} strokeWidth={w * (baseKey === "rivers" ? 1.25 : 1)} strokeLinecap="round" />
              <text x={16} y={44} textAnchor="middle" fill={inks.mute}>{disLabels[i]}</text>
            </g>
          ))}
        </svg>
        {flowMode === "today" && (
          <svg width={220} height={30} fontFamily={mono} fontSize={10}>
            {[0.25, 1, 4, 16].map((r, i) => (
              <g key={r} transform={`translate(${i * 52},0)`}>
                <line x1={2} x2={38} y1={9} y2={9} stroke={inks.river} strokeWidth={pulseWidth(173, r) * (baseKey === "rivers" ? 1.25 : 1)} strokeLinecap="round" />
                <text x={20} y={27} textAnchor="middle" fill={inks.mute}>{r === 0.25 ? "¼" : r}×</text>
              </g>
            ))}
          </svg>
        )}
        <p className="text-[12px] text-muted-foreground">{flowMode === "today"
          ? "Reaches near a gauge follow its flow: width × √(flow ÷ mean flow). Fainter reaches have no gauge and keep their mean width."
          : "Width by mean annual flow (HydroRIVERS)."} Creeks draining 10 to 300 km² appear from 3× zoom.</p>
      </div>
      <div>
        {baseKey === "relief" && <>
          <div className="kicker mb-1">Height (m)</div>
          <svg width={220} height={44} fontFamily={mono} fontSize={10}>
            <defs>
              <linearGradient id="hyp">
                {land.map(([z, c]) => <stop key={z} offset={`${(z / top) * 100}%`} stopColor={c} />)}
              </linearGradient>
            </defs>
            <rect x={2} y={4} width={200} height={12} fill="url(#hyp)" stroke={inks.line} />
            {[0, 1000, 2000, 3000].map((zz) => (
              <g key={zz} transform={`translate(${2 + (zz / top) * 200},0)`}>
                <line y1={16} y2={21} stroke={inks.mute} />
                <text y={33} textAnchor="middle" fill={inks.mute}>{zz.toLocaleString("en-CA")}</text>
              </g>
            ))}
          </svg>
        </>}
        {baseKey === "watersheds" && <>
          <div className="kicker mb-1">Basins</div>
          <svg width={220} height={44} fontFamily={mono} fontSize={11}>
            <line x1={2} x2={44} y1={10} y2={10} stroke={inks.divide} strokeWidth={1.6} strokeDasharray="7 2 1.5 2" />
            <text x={52} y={14} fill={inks.ink}>main divide</text>
            {[0.025, 0.065, 0.105, 0.145].map((o, i) => (
              <rect key={o} x={2 + i * 11} y={24} width={10} height={12} fill={inks.ink} fillOpacity={o} stroke={inks.mute} strokeWidth={0.5} />
            ))}
            <text x={52} y={34} fill={inks.ink}>sub-basins (level 6)</text>
          </svg>
          <p className="text-[12px] text-muted-foreground">The four tones only tell neighbouring level 4 basins apart. Point at a sub-basin for its name, size and heights; click to keep it.</p>
        </>}
        {baseKey === "rivers" && <>
          <div className="kicker mb-1">Drawn</div>
          <p className="text-muted-foreground">Every reach draining 300 km² or more; widths by mean annual flow.</p>
        </>}
        <svg width={220} height={40} fontFamily={mono} fontSize={11} className="mt-2">
          <rect x={2} y={4} width={22} height={12} fill={inks.ink} fillOpacity={theme === "dark" ? 0.16 : 0.11} stroke={inks.mute} strokeWidth={0.5} />
          <text x={32} y={14} fill={inks.ink}>built-up area</text>
          <rect x={2} y={24} width={22} height={12} fill={inks.water} stroke={inks.waterEdge} strokeWidth={0.5} />
          <text x={32} y={34} fill={inks.ink}>lake or reservoir</text>
        </svg>
      </div>
    </div>
  );
};
