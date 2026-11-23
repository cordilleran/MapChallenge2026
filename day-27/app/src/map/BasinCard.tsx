import * as d3 from "d3";
import type { BasinGroup, BasinInfo } from "@/map/basemap";
import type { Inks } from "@/map/palette";

// A sub-basin on the watersheds map (HydroBASINS level 6): its name, size and heights, and the main basin it sits in.
// The name says where it came from: the lowest gauge inside, a gauge on its main river, the stream at its outlet, or
// its largest lake.

const HOW: Record<NonNullable<BasinInfo["src"]>, string> = {
  gauge: "named by its lowest gauge",
  stem: "named by a gauge on its main river",
  outlet: "named by the stream at its outlet",
  lake: "named by its largest lake",
};
const km2 = (a: number) => `${d3.format(",")(a)} km²`;

export const BasinCard = ({ id, b, grp, inks, onClose }: { id: number; b: BasinInfo; grp?: BasinGroup; inks: Inks; onClose?: () => void }) => (
  <div className="rounded-sm border bg-background/95 p-3 text-sm shadow-sm" style={{ width: 288 }}>
    <div className="flex items-start justify-between gap-2">
      <div>
        <div className="leading-tight">{b.n ?? `Sub-basin ${b.pf}`}</div>
        <div className="font-mono text-[11px] text-muted-foreground">
          HydroBASINS level 6 · {b.src ? HOW[b.src] : "no gauge, stream or lake to name it"}
        </div>
      </div>
      {onClose && <button className="font-mono text-xs text-muted-foreground" onClick={onClose} aria-label="Close">✕</button>}
    </div>
    <div className="mt-2 font-mono text-[11px] leading-snug text-muted-foreground">
      <div><span style={{ color: inks.ink }}>{km2(b.a)}</span> of its own; {km2(b.up)} with everything upstream</div>
      {b.z && <div>height {d3.format(",")(Math.max(0, b.z[0]))} to {d3.format(",")(b.z[1])} m, mean {d3.format(",")(b.z[2])} m{b.cov < 0.95 ? " (part of it lies off the relief)" : ""}</div>}
      <div>{b.ng === 0 ? "no gauges" : b.ng === 1 ? "1 gauge" : `${b.ng} gauges`} on this map</div>
      {grp && (
        <div className="mt-1.5 border-t pt-1.5">
          Within the {grp.n ? `${grp.n.replace(/ River$/, "")} basin` : "larger basin"} (level 4, dashed): {km2(grp.a)}
          {grp.z ? `, ${d3.format(",")(Math.max(0, grp.z[0]))} to ${d3.format(",")(grp.z[1])} m` : ""}
        </div>
      )}
      <div className="mt-1 text-[10px]">Pfafstetter code {b.pf} · id {id}</div>
    </div>
  </div>
);
