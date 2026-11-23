import * as d3 from "d3";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";

// Everything scripts/build_basemap.py writes to public/data/base, typed for the page.

type Stops = [number, string][];
export type Meta = {
  proj: { parallels: [number, number]; rotate: [number, number]; R: number; proj4: string };
  image: { xmin: number; ymin: number; xmax: number; ymax: number; width: number; height: number; res: number };
  bbox: [number, number, number, number];
  zExag: number;
  disBreaks: number[];
  tints: Record<"light" | "dark", { sea: Stops; land: Stops }>;
  sources: Record<string, string>;
};

export type Place = { name: string; lon: number; lat: number; kind: "city" | "town" | "peak"; rank?: number; elev?: number; hand?: boolean; minK?: number };
// A named lake or reservoir: a point well inside it, its long axis (degrees from east, in a km frame) and size (km)
export type LakeLabel = { name: string; res: boolean; area: number; lon: number; lat: number; ang: number; len: number; wid: number; inner: number };
export type BasinInfo = {
  n: string | null; src: "gauge" | "stem" | "outlet" | "lake" | null; g: string | null; ng: number; p: number; pf: number;
  a: number; up: number; z: [number, number, number] | null; cov: number;
};
export type BasinGroup = { n: string | null; a: number; z: [number, number] | null };
type FC<P = Record<string, unknown>> = GeoJSON.FeatureCollection<GeoJSON.Geometry, P>;

export type Basemap = {
  meta: Meta;
  rivers: FC<{ cls: number; tier: 0 | 1 }>;          // reaches with no donor gauge (scripts/build_pulse.py)
  pulse: FC<{ g: string; tier: 0 | 1; dis: number }>; // reaches that follow a donor gauge
  rivlabels: FC<{ name: string }>;
  rivlabelsG: FC<{ name: string; g: string; minK: number }>;   // a label for each gauged river (build_pulse.py)
  lakes: FC;
  lakelabels: LakeLabel[];
  urban: FC;
  majors: FC<{ pfaf4: number }>;
  basinInfo: { basins: Record<string, BasinInfo>; groups: Record<string, BasinGroup> };
  fineCells: [number, number][];   // 1-degree cells with reaches of 10 to 300 km2, in fine/<lon>_<lat>.json
  land: FC;
  borders: FC<{ kind: "country" | "state" }>;
  basins: FC<{ id: number; tone: number }>;
  divides: FC<{ pa: number; pb: number }>;
  places: Place[];
  world: GeoJSON.FeatureCollection | GeoJSON.Feature;
};

export const asset = (name: string) => `${import.meta.env.BASE_URL}data/base/${name}`;

const get = async <T,>(name: string): Promise<T> => {
  const res = await fetch(asset(name));
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return res.json() as Promise<T>;
};

export const loadBasemap = async (): Promise<Basemap> => {
  const [meta, rivers, pulse, rivlabels, rivlabelsG, lakes, lakelabels, land, urban, borders, basins, majors, basinInfo, divides, places, fineCells, worldTopo] = await Promise.all([
    get<Meta>("meta.json"), get<Basemap["rivers"]>("rivers_static.json"), get<Basemap["pulse"]>("pulse.json"), get<Basemap["rivlabels"]>("rivlabels.json"),
    get<Basemap["rivlabelsG"]>("rivlabels_g.json"), get<FC>("lakes.json"), get<LakeLabel[]>("lakelabels.json"), get<FC>("land.json"), get<FC>("urban.json"),
    get<Basemap["borders"]>("borders.json"), get<Basemap["basins"]>("basins.json"), get<Basemap["majors"]>("majors.json"),
    get<Basemap["basinInfo"]>("basin_info.json"), get<Basemap["divides"]>("divides.json"), get<Place[]>("places.json"),
    get<[number, number][]>("fine/index.json"), get<Topology<{ land: GeometryCollection }>>("world-land-110m.json"),
  ]);
  // Rewind for D3: GeoJSON from GDAL is RFC 7946 (counter-clockwise outer rings); d3-geo wants clockwise,
  // or it fills the whole globe instead of the polygon.
  for (const fc of [lakes, land, basins, urban, majors]) for (const f of fc.features) rewind(f.geometry);
  return { meta, rivers, pulse, rivlabels, rivlabelsG, lakes, lakelabels, land, urban, borders, basins, majors, basinInfo, divides, places, fineCells,
    world: feature(worldTopo, worldTopo.objects.land) };
};

const rewind = (g: GeoJSON.Geometry) => {
  const fix = (rings: GeoJSON.Position[][]) =>
    rings.forEach((ring, i) => {
      // d3.polygonArea is positive for rings clockwise in lon/lat (y up), which is what d3-geo wants for an
      // outer ring; holes go the other way.
      const area = d3.polygonArea(ring as [number, number][]);
      if ((i === 0 && area < 0) || (i > 0 && area > 0)) ring.reverse();
    });
  if (g.type === "Polygon") fix(g.coordinates);
  if (g.type === "MultiPolygon") g.coordinates.forEach(fix);
};

// The page's projection: D3's spherical Lambert conformal conic, the same one the relief was warped onto
// (meta.proj). At scale k (pixels per unit sphere), a projected metre is k / R pixels.
export const makeProjection = (meta: Meta) =>
  d3.geoConicConformal().parallels(meta.proj.parallels).rotate(meta.proj.rotate);

// Where the relief images sit, in the pixel space of a projection with scale k and translate [tx, ty].
export const imageBox = (meta: Meta, k: number, [tx, ty]: [number, number]) => {
  const s = k / meta.proj.R;
  const { xmin, xmax, ymin, ymax } = meta.image;
  return { x: tx + s * xmin, y: ty - s * ymax, width: s * (xmax - xmin), height: s * (ymax - ymin) };
};

// Fine reaches (10 to 300 km2) for one 1-degree cell: without a donor gauge (cls) or with one (g, dis)
export type FineCell = FC<{ cls?: number; tier: 2; g?: string; dis?: number }>;
export const loadFineCell = (lon: number, lat: number) => get<FineCell>(`fine/${lon}_${lat}.json`);
