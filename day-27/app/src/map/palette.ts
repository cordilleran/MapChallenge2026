// Map inks, from the site palette (site/styles.css, shared/R/look.R). No new hues: water is the site's river
// blue, the event is the site's amber, everything else is ink at some strength.
export type Theme = "light" | "dark";

export const INKS = {
  light: {
    ground: "#eef2f4", paper: "#f4f2ea", ink: "#0f1c26", mute: "#5d6f7c", line: "#cdd8de",
    river: "#2b6f94", water: "#cfe0e8", waterEdge: "#8fb3c6", sea: "#dbe7ed",
    amber: "#b76a00", calm: "#5d6f7c", halo: "rgba(244,242,234,.85)", divide: "#3b4a55",
    // three strengths of the site amber, weak to strong (rise size; percentile of normal)
    amberRamp: ["#d8a457", "#b76a00", "#7a3f00"],
  },
  dark: {
    ground: "#0c1822", paper: "#13212b", ink: "#e9f1f5", mute: "#8aa0ae", line: "#1d3141",
    river: "#7fb7d6", water: "#16334a", waterEdge: "#3f6f8c", sea: "#0a1620",
    amber: "#ffb454", calm: "#8aa0ae", halo: "rgba(12,24,34,.85)", divide: "#b9c8d2",
    amberRamp: ["#a87a42", "#ffb454", "#ffdca6"],
  },
} as const;
export type Inks = (typeof INKS)[Theme];

// Base map options. Each is a recipe over the same layers; see the README for why these three.
export type BaseKey = "relief" | "rivers" | "watersheds";
export const BASES: { key: BaseKey; label: string; blurb: string }[] = [
  { key: "relief", label: "Relief", blurb: "Height tints and hillshade; rivers by discharge." },
  { key: "rivers", label: "Rivers", blurb: "The drainage network on paper, every reach over 300 km² of catchment." },
  { key: "watersheds", label: "Watersheds", blurb: "Divides between the main basins, and their sub-basins." },
];

export type Recipe = {
  tint: boolean; shade: number; land: boolean; rivers: number; riverDetailFrom: number;
  basins: boolean; divides: boolean; riverLabels: boolean;
};
export const RECIPES: Record<BaseKey, Recipe> = {
  relief: { tint: true, shade: 1, land: false, rivers: 0.9, riverDetailFrom: 2, basins: false, divides: false, riverLabels: true },
  rivers: { tint: false, shade: 0.45, land: true, rivers: 1, riverDetailFrom: 0, basins: false, divides: false, riverLabels: true },
  watersheds: { tint: false, shade: 0.55, land: true, rivers: 0.55, riverDetailFrom: 3, basins: true, divides: true, riverLabels: false },
};

// River widths (px at any zoom) by mean annual discharge class (meta.disBreaks: 0, 10, 30, 100, 300, 1000 m3/s).
export const RIVER_WIDTH = [0.45, 0.7, 1.0, 1.5, 2.2, 3.2];

// River width as a smooth function of flow, through the class widths at each class's middle flow, so a pulsing
// reach on a normal day is as wide as it is on the mean-flow map. Past 1,700 m³/s it grows 0.8 px per doubling.
const Q_MID = [4, 17, 55, 173, 548, 1700];
export const riverWidth = (q: number) => {
  if (!(q > 0)) return RIVER_WIDTH[0];
  const lq = Math.log(q);
  if (lq <= Math.log(Q_MID[0])) return RIVER_WIDTH[0];
  for (let i = 1; i < Q_MID.length; i++) {
    if (lq <= Math.log(Q_MID[i])) {
      const t = (lq - Math.log(Q_MID[i - 1])) / (Math.log(Q_MID[i]) - Math.log(Q_MID[i - 1]));
      return RIVER_WIDTH[i - 1] + t * (RIVER_WIDTH[i] - RIVER_WIDTH[i - 1]);
    }
  }
  return Math.min(9, RIVER_WIDTH[5] + 0.8 * Math.log2(q / Q_MID[5]));
};

// The river pulse: a reach's mean-flow width times the square root of its flow over its mean flow, so a reach at
// 4x its mean is twice as wide and one at a quarter is half as wide (channels widen roughly as the square root of
// flow downstream; here it is a drawing rule, not a hydraulic claim). Capped at 10 px.
export const pulseWidth = (dis: number, ratio: number) => Math.min(10, Math.max(0.3, riverWidth(dis) * Math.sqrt(ratio)));
