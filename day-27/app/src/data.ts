import type { Inks } from "@/map/palette";
// The gauge file written by day-27/scripts/build_gauges.py, and the encodings every view shares.

export type Gauge = {
  id: string;
  name: string;
  src: "BC" | "WA";
  lat: number;
  lon: number;
  area: number | null;      // drainage area, km²
  reg: boolean;             // regulated (HYDAT flag; for WA, a hand list of gauges below dams or diversions)
  base: "1991-2020" | "record" | null; // the baseline the normal comes from
  maf: number | null;       // mean daily flow over that baseline, m³/s
  q: (number | null)[];     // daily mean flow, m³/s, one per day of the window
  rise: (number | null)[];  // flow over the median of the 7 days before (the Grid-2021 rule); a rise is ≥ 1.5
  norm: (number | null)[];  // flow over the 1991-2020 median for that week of the year
  nq: (number | null)[];    // the 1991-2020 median flow for that week of the year (m3/s), drawn as the card's normal
  pc: (number | null)[];    // percentile of that week's 1991-2020 flows; 101 = above the window's 1991-2020 maximum
  ipk?: { day: number; h: number; m: number; q: number }; // BC: the 2021 instantaneous peak, if it fell in the window
  hourly?: boolean;         // WA: an hourly series exists in data/iv/
};

export type GaugeData = { source: string; start: string; days: number; rule: string; normal: string; gauges: Gauge[] };

export const key = (g: Gauge) => `${g.src}-${g.id}`;

// Day index i (0-based) to a date. The window runs from November 1 to December 7, 2021 (month first, GW 11-22).
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const dateOf = (start: string, i: number) => {
  const d = new Date(`${start}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d;
};
export const longDate = (start: string, i: number) => {
  const d = dateOf(start, i);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, 2021`;
};
export const shortDate = (start: string, i: number) => {
  const d = dateOf(start, i);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;
};

export const isRise = (g: Gauge, i: number) => (g.rise[i] ?? 0) >= 1.5;

// Rise size: log scale from 1.5x to 25x, 3.6 to 8 px; three strengths of the site amber.
export const RISE_STOPS = [1.5, 3, 8, 20];
export const riseRadius = (r: number) => 3.6 + 4.4 * Math.min(1, Math.max(0, Math.log(r / 1.5) / Math.log(25 / 1.5)));
export const riseStep = (r: number) => (r >= 8 ? 2 : r >= 3 ? 1 : 0);

// Flow against normal: classes of the 1991-2020 percentile for that week of the year.
export const PC_CLASSES = [
  { lo: -1, label: "below the 75th" },
  { lo: 75, label: "75th to 90th" },
  { lo: 90, label: "90th to 95th" },
  { lo: 95, label: "95th and above" },
  { lo: 101, label: "above the 1991–2020 maximum" },
] as const;
export const pcClass = (p: number) => (p >= 101 ? 4 : p >= 95 ? 3 : p >= 90 ? 2 : p >= 75 ? 1 : 0);
export const pcRadius = [3.0, 3.5, 4.2, 5.0, 5.9];
// One style per class for the map, legend and strips. The 95th percentile is the page's threshold, so 95th and
// above takes the darkest amber; above the 1991-2020 maximum keeps it and adds an ink outline and a larger dot.
export const pcStyle = (inks: Inks, c: number) => ({
  fill: [inks.calm, inks.amberRamp[0], inks.amberRamp[1], inks.amberRamp[2], inks.amberRamp[2]][c],
  alpha: [0.55, 0.9, 0.85, 0.92, 0.95][c],
  r: pcRadius[c],
  stroke: c === 4 ? inks.ink : inks.paper,
  sw: c === 4 ? 1 : 0.6,
});

// Per-day summaries for the strips
export const risesPerDay = (gauges: Gauge[], days: number) =>
  Array.from({ length: days }, (_, i) => {
    const steps = [0, 0, 0];
    for (const g of gauges) if (isRise(g, i)) steps[riseStep(g.rise[i] as number)]++;
    return { i, steps, total: steps[0] + steps[1] + steps[2] };
  });

export const normalPerDay = (gauges: Gauge[], days: number) =>
  Array.from({ length: days }, (_, i) => {
    const cls = [0, 0, 0, 0, 0];
    const ratios: number[] = [];
    for (const g of gauges) {
      const p = g.pc[i];
      if (p === null || p === undefined) continue;
      cls[pcClass(p)]++;
      if (g.norm[i] !== null) ratios.push(g.norm[i] as number);
    }
    ratios.sort((a, b) => a - b);
    const n = cls.reduce((a, b) => a + b, 0);
    return { i, cls, n, median: ratios.length ? ratios[Math.floor(ratios.length / 2)] : null };
  });

export const loadGauges = async (): Promise<GaugeData> => {
  const res = await fetch(`${import.meta.env.BASE_URL}data/gauges.json`);
  if (!res.ok) throw new Error(`data/gauges.json: ${res.status}`);
  return res.json();
};

export const loadHourly = async (g: Gauge): Promise<(number | null)[] | null> => {
  if (!g.hourly) return null;
  const res = await fetch(`${import.meta.env.BASE_URL}data/iv/${key(g)}.json`);
  return res.ok ? (await res.json()).q : null;
};
