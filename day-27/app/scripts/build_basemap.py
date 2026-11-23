"""Build the Day 27 base map: relief images and hydrography, in the page's projection.

    python -I scripts/build_basemap.py RAW_DIR HYBAS_ZIP public/data/base

RAW_DIR holds the downloads listed in SOURCES below; HYBAS_ZIP is hybas_na_lev06_v1c.zip (HydroBASINS v1c, level 6, North America).
Reads public/data/gauges.json (build_gauges.py) to name the sub-basins, so run it after the gauge steps.

Projection: Lambert conformal conic on a sphere (parallels 46 and 52 N, central meridian 122 W, origin on the
equator, R = 6,371,008.8 m). d3.geoConicConformal works on a sphere, so the images are warped onto the same
sphere; a WGS84 ellipsoid here would shift them by up to ~20 km against the vectors D3 draws. meta.json records
the image extent in metres; the page turns metres into pixels with the same scale and translate as D3.

Outputs (all in OUT):
  tint-{light,dark}-{land,sea}.webp hypsometric and bathymetric tint, RGB; the page clips the land image to the
                                    vector coast, so the coast is the OSM line, not the 400 m relief's
  shadow.webp, light.webp           hillshade split into shadows (ink with alpha) and highlights (white with
                                    alpha), so one pair works over any tint or ground, light or dark
  rivlabels.json   named lines for river labels, traced downstream from a start point
  lakes.json       HydroLAKES polygons of 0.5 km2 or more; lakelabels.json: named lakes and reservoirs
  land.json        OSM land polygons (simplified), the coast; urban.json: Natural Earth urban areas
  basins.json      HydroBASINS level 6 with a tone per main basin; basin_info.json: name, parent, area, heights
  borders.json, divides.json, places.json (cities, the flood towns, peaks with the zoom they appear from)
  .build/reaches.json  every HydroRIVERS reach draining 10 km2 or more, for build_pulse.py
  meta.json        projection, image extent, tint stops for the legend, sources
"""
import collections
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio import features as rfeatures
from rasterio.transform import from_origin
from scipy import ndimage

raw, hybas_zip, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
tmp = Path(__file__).resolve().parent.parent / ".build"   # scratch, outside public/ so it never ships
tmp.mkdir(exist_ok=True)

R = 6_371_008.8
PROJ = f"+proj=lcc +lat_1=46 +lat_2=52 +lat_0=0 +lon_0=-122 +R={R} +units=m +no_defs"
BBOX = (-131.5, 45.05, -111.5, 54.0)   # lon/lat the page may show: gauges plus room to pan (the ETOPO tiles start at 45 N)
RES = 400                               # metres per pixel; ~2,700 px across
Z_EXAG = 2.2                            # vertical exaggeration for the shading at this scale
DIS_BREAKS = [0, 10, 30, 100, 300, 1000, 1e9]          # mean annual discharge classes, m3/s (HydroRIVERS DIS_AV_CMS)
SOURCES = {
    "relief": "ETOPO 2022 15 arc-second surface (NOAA NCEI, public domain), doi:10.25921/fd45-gt74",
    "rivers": "HydroRIVERS v1.0 (Lehner & Grill 2013, WWF HydroSHEDS), free with attribution",
    "basins": "HydroBASINS v1c level 6 (Lehner & Grill 2013, WWF HydroSHEDS)",
    "vectors": "Natural Earth 10 m boundaries, populated places, urban areas (public domain)",
    "coast": "OpenStreetMap land polygons, simplified (osmdata.openstreetmap.de; ODbL, © OpenStreetMap contributors)",
    "lakes": "HydroLAKES v1.0 (Messager et al. 2016, WWF HydroSHEDS; CC BY 4.0)",
    "peaks": "GeoNames (CC BY 4.0)",
    "gauges": "HYDAT (Water Survey of Canada); USGS NWIS",
}


def run(*args):
    subprocess.run([str(a) for a in args], check=True, capture_output=True)


# ── 1. Relief: warp ETOPO onto the page's sphere ─────────────────────────────────
def projected_extent():
    t = Transformer.from_crs("EPSG:4326", PROJ, always_xy=True)
    lon = np.r_[np.linspace(BBOX[0], BBOX[2], 60), np.full(60, BBOX[2]), np.linspace(BBOX[2], BBOX[0], 60), np.full(60, BBOX[0])]
    lat = np.r_[np.full(60, BBOX[1]), np.linspace(BBOX[1], BBOX[3], 60), np.full(60, BBOX[3]), np.linspace(BBOX[3], BBOX[1], 60)]
    x, y = t.transform(lon, lat)
    # The inscribed rectangle keeps the image inside the downloaded lon/lat box (no empty corners).
    xmin, xmax = np.max(x[lon == BBOX[0]]), np.min(x[lon == BBOX[2]])
    ymin, ymax = np.max(y[lat == BBOX[1]]), np.min(y[lat == BBOX[3]])
    snap = lambda v, f: f(v / RES) * RES
    return snap(xmin, np.ceil), snap(ymin, np.ceil), snap(xmax, np.floor), snap(ymax, np.floor)


xmin, ymin, xmax, ymax = projected_extent()
vrt, dem_path = tmp / "etopo.vrt", tmp / "dem_lcc.tif"
run("gdalbuildvrt", "-q", vrt, *sorted(raw.glob("ETOPO_2022_v1_15s_*_surface.tif")))
run("gdalwarp", "-q", "-overwrite", "-s_srs", "EPSG:4326", "-t_srs", PROJ, "-te", xmin, ymin, xmax, ymax,
    "-tr", RES, RES, "-r", "cubic", "-ot", "Float32", vrt, dem_path)
with rasterio.open(dem_path) as src:
    z = src.read(1).astype("float64")
H, W = z.shape
print(f"relief {W} x {H} px at {RES} m; z {z.min():.0f} to {z.max():.0f} m")

# ── 2. Hillshade: several lights, generalised in the lowlands ───────────────────
def shade(elev, azimuth, altitude=45.0):
    dzdy, dzdx = np.gradient(elev * Z_EXAG, RES)       # rows run south, so dzdy is d/d(-north)
    slope = np.arctan(np.hypot(dzdx, dzdy))
    aspect = np.arctan2(-dzdx, dzdy)                    # 0 = facing north, clockwise positive
    az, alt = np.radians(azimuth), np.radians(altitude)
    return np.clip(np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect), 0, 1)


land = z > 0
zl = np.where(land, z, z * 0.25)                         # soften the seabed so the shelf reads, the coast stays first
lights = {315: 0.50, 270: 0.20, 0: 0.18, 225: 0.12}      # north-west first, the cartographic convention
hs = sum(w * shade(zl, a) for a, w in lights.items())
hs_soft = sum(w * shade(ndimage.gaussian_filter(zl, 2.5), a) for a, w in lights.items())
# Lowlands take the smoothed shade (valley floors read calm), peaks keep the sharp one: Patterson's
# texture shading in its simplest form.
mix = np.clip((z - 200) / 1600, 0, 1) ** 0.8
hs = hs_soft * (1 - mix) + hs * mix
flat = np.sin(np.radians(45))
dark = np.clip((flat - hs) / flat, 0, 1) ** 0.9
bright = np.clip((hs - flat) / (1 - flat), 0, 1)
sea_damp = np.where(land, 1.0, 0.35)
ink = (15, 28, 38)
shadow = np.dstack([np.full((H, W), c, np.uint8) for c in ink] + [(dark * 0.62 * sea_damp * 255).astype(np.uint8)])
light = np.dstack([np.full((H, W), 255, np.uint8)] * 3 + [(bright * 0.55 * sea_damp * 255).astype(np.uint8)])
Image.fromarray(shadow, "RGBA").save(out / "shadow.webp", quality=80, alpha_quality=55, method=6)
Image.fromarray(light, "RGBA").save(out / "light.webp", quality=80, alpha_quality=55, method=6)

# ── 3. Tints: muted hypsometric land, river-blue sea ────────────────────────────
TINTS = {
    "light": {"sea": [(-3000, "#c5d6df"), (-200, "#d6e3ea"), (0, "#e3ecf0")],
              "land": [(0, "#e9ecdf"), (300, "#e4e6d2"), (900, "#ddd9c2"), (1600, "#d6ccb2"),
                       (2300, "#d9d1c1"), (3000, "#efede8"), (4400, "#fbfbfa")]},
    "dark": {"sea": [(-3000, "#060f16"), (-200, "#0a1620"), (0, "#0e1b25")],
             "land": [(0, "#17242c"), (300, "#1b2a30"), (900, "#223035"), (1600, "#2b363a"),
                      (2300, "#333d41"), (3000, "#46505a"), (4400, "#5c6670")]},
}


def ramp(values, stops):
    xs = [s[0] for s in stops]
    rgb = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for _, c in stops], float)
    return np.dstack([np.interp(values, xs, rgb[:, k]) for k in range(3)])


# Two images per theme: land colours everywhere (the sea takes the lowland colour) and sea colours everywhere.
# The page draws the sea image, then the land image clipped to the vector coast, so the 400 m relief's own
# coast never shows against the finer OSM line.
for mode, t in TINTS.items():
    for part, vals in (("land", np.maximum(z, 0)), ("sea", np.minimum(z, 0))):
        img = ramp(vals, t[part])
        Image.fromarray(img.round().astype(np.uint8), "RGB").save(out / f"tint-{mode}-{part}.webp",
                                                                  quality=88 if part == "land" else 70, method=6)
    (out / f"tint-{mode}.webp").unlink(missing_ok=True)

# ── 4. Vectors ───────────────────────────────────────────────────────────────────
clip = [str(v) for v in BBOX]


def ogr(dst, src, *args, prec=4):
    Path(dst).unlink(missing_ok=True)   # the GeoJSON driver cannot overwrite a file in place
    run("ogr2ogr", "-f", "GeoJSON", "-overwrite", "-spat", *clip, "-clipsrc", *clip, "-lco", f"COORDINATE_PRECISION={prec}",
        "-lco", "RFC7946=YES", dst, src, *args)


def feats(path):
    return json.load(open(path))["features"]


def save(path, fs):
    json.dump({"type": "FeatureCollection", "features": fs}, open(path, "w"), separators=(",", ":"))


def polys(g):
    """The polygons of a geometry; a clip can return a collection of polygons and stray lines"""
    if g["type"] == "GeometryCollection":
        return [p for x in g["geometries"] for p in polys(x)]
    return g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]] if g["type"] == "Polygon" else []


def km(c):
    """lon/lat to km on a local equirectangular frame (good to a few per cent over one lake or island)"""
    c = np.asarray(c, float)
    return np.column_stack([c[:, 0] * 111.32 * np.cos(np.radians(c[:, 1].mean())), c[:, 1] * 110.57])


def ring_km2(ring):
    xy = km(ring)
    return abs(np.dot(xy[:, 0], np.roll(xy[:, 1], -1)) - np.dot(xy[:, 1], np.roll(xy[:, 0], -1))) / 2


def inside(pt, ring):
    x, y = pt
    xs, ys = ring[:, 0], ring[:, 1]
    x2, y2 = np.roll(xs, -1), np.roll(ys, -1)
    cross = ((ys > y) != (y2 > y)) & (x < (x2 - xs) * (y - ys) / np.where(y2 - ys == 0, 1e-12, y2 - ys) + xs)
    return bool(np.count_nonzero(cross) % 2)


def in_poly(pt, g):
    return any(inside(pt, np.asarray(p[0])) and not any(inside(pt, np.asarray(h)) for h in p[1:]) for p in polys(g))


# Coast: OpenStreetMap land polygons (simplified for small scales), much finer than Natural Earth 10 m on the
# fjord coast. Islands under 0.1 km2 are dropped (about two pixels at the closest zoom).
osm = next(raw.glob("simplified-land-polygons-complete-3857/**/simplified_land_polygons.shp"))
(tmp / "land_osm.json").unlink(missing_ok=True)
# The lon/lat box is a rectangle in Web Mercator too, so the clip runs in the source's own metres. (Clipping
# after reprojection dropped the continent, a single polygon of millions of vertices.)
mx0, my0 = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True).transform(BBOX[0], BBOX[1])
mx1, my1 = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True).transform(BBOX[2], BBOX[3])
merc = [str(v) for v in (mx0, my0, mx1, my1)]
run("ogr2ogr", "-f", "GeoJSON", "-s_srs", "EPSG:3857", "-t_srs", "EPSG:4326", "-spat", *merc, "-clipsrc", *merc, "-makevalid",
    "-lco", "COORDINATE_PRECISION=4", "-lco", "RFC7946=YES", tmp / "land_osm.json", osm)
land_polys = [p for f in feats(tmp / "land_osm.json") for p in polys(f["geometry"]) if ring_km2(p[0]) >= 0.1]
save(out / "land.json", [{"type": "Feature", "properties": {}, "geometry": {"type": "MultiPolygon", "coordinates": land_polys}}])

# Lakes: HydroLAKES, 1 km2 and up; reservoirs are Lake_type 2. Names from HydroLAKES, or failing that the GeoNames
# lake or reservoir whose point falls inside the polygon.
hl = next(raw.glob("HydroLAKES_polys_v10_shp/**/HydroLAKES_polys_v10.shp"))
ogr(tmp / "lakes_hl.json", hl, "-where", "Lake_area >= 1", "-select", "Hylak_id,Lake_name,Lake_type,Lake_area", "-simplify", "0.0008")
lakes = []
for f in feats(tmp / "lakes_hl.json"):   # a clip can turn a lake into a collection with stray lines; keep the polygons
    g = f["geometry"] or {"type": "None"}
    parts = [x for x in (g.get("geometries") or [g]) if x["type"] in ("Polygon", "MultiPolygon")]
    if parts:
        lakes.append(dict(f, geometry={"type": "MultiPolygon", "coordinates": [p for x in parts for p in polys(x)]}))
# lakes under 10 km2 keep 3 decimals (about 80 m), the larger 4
save(out / "lakes.json", [{"type": "Feature", "properties": {"t": f["properties"]["Lake_type"]},
                           "geometry": {"type": "MultiPolygon", "coordinates": [[[[round(x, 4 if f["properties"]["Lake_area"] >= 10 else 3),
                                                                                    round(y, 4 if f["properties"]["Lake_area"] >= 10 else 3)]
                                                                                   for x, y in r] for r in p] for p in polys(f["geometry"])]}}
                          for f in lakes])


def lake_label(f):
    """A label point well inside the lake, and the lake's long axis (angle and length), for a label along it."""
    big = max(polys(f["geometry"]), key=lambda p: ring_km2(p[0]))
    outer = np.asarray(big[0])
    xy = km(outer)
    c = xy - xy.mean(0)
    w, v = np.linalg.eigh(c.T @ c)
    ax = v[:, 1]                                          # the long axis
    along, across = c @ ax, c @ v[:, 0]
    # candidate points: a grid over the lake; keep the one farthest from the shore
    lo0, la0 = outer.min(0)
    lo1, la1 = outer.max(0)
    best, bd = None, -1.0
    for gx in np.linspace(lo0, lo1, 24):
        for gy in np.linspace(la0, la1, 24):
            if not in_poly((gx, gy), {"type": "Polygon", "coordinates": big}):
                continue
            d = np.min(np.hypot(*(km(np.vstack([outer, [gx, gy]]))[:-1] - km(np.vstack([outer, [gx, gy]]))[-1]).T))
            if d > bd:
                best, bd = (gx, gy), d
    if best is None:
        best = tuple(outer.mean(0))
    ang = float(np.degrees(np.arctan2(ax[1], ax[0])))     # east = 0, north = 90, in the km frame
    ang = ang - 180 if ang > 90 else ang + 180 if ang < -90 else ang
    return {"lon": round(best[0], 4), "lat": round(best[1], 4), "ang": round(ang, 1),
            "len": round(float(along.max() - along.min()), 1), "wid": round(float(across.max() - across.min()), 1),
            "inner": round(bd, 2)}


gn_lakes = [r.rstrip("\n").split("\t") for r in open(raw / "geonames_lakes.tsv", encoding="utf-8")]
gl_xy = np.array([[float(r[3]), float(r[2])] for r in gn_lakes])


LAKE_NAMES = {"Arrow": "Arrow Lakes"}   # entered by hand: HydroLAKES merges Upper and Lower Arrow Lake


def gn_lake_name(f, base=None):
    """The gazetteer lake inside the polygon; with base, only a name that contains it ("Chilko" -> "Chilko Lake")."""
    best = None
    for p in polys(f["geometry"]):
        o = np.asarray(p[0])
        cand = np.nonzero((gl_xy[:, 0] >= o[:, 0].min()) & (gl_xy[:, 0] <= o[:, 0].max()) & (gl_xy[:, 1] >= o[:, 1].min()) & (gl_xy[:, 1] <= o[:, 1].max()))[0]
        for k in cand:
            if (base is None or base in gn_lakes[k][1]) and in_poly(tuple(gl_xy[k]), f["geometry"]):
                # a reservoir name beats a lake name (the pool keeps the old lake's name in some gazetteers)
                if best is None or (gn_lakes[k][4] == "RSV" and gn_lakes[best][4] != "RSV"):
                    best = k
    return gn_lakes[best][1] if best is not None else None


lake_labels = []
for f in lakes:
    p = f["properties"]
    if p["Lake_area"] < 2:
        continue
    nm = p["Lake_name"]
    if not nm or not re.search(r"\b(Lake|Lakes|Reservoir|Pond|Lac|Pool)\b", nm):
        # HydroLAKES often drops the generic ("Arrow", "Kootenay"); the gazetteer name inside the lake has it
        nm = LAKE_NAMES.get(nm) or (gn_lake_name(f, nm) or f"{nm} Lake" if nm else gn_lake_name(f))
    if nm:
        lake_labels.append({"name": nm, "res": p["Lake_type"] == 2, "area": round(p["Lake_area"], 1), **lake_label(f)})
json.dump(lake_labels, open(out / "lakelabels.json", "w"), separators=(",", ":"))

# Built-up areas: Natural Earth 10 m urban areas (from MODIS land cover)
ogr(out / "urban.json", raw / "ne_10m_urban_areas/ne_10m_urban_areas.shp", "-select", "area_sqkm", "-simplify", "0.002")

ogr(tmp / "adm0.json", raw / "ne_10m_admin_0_boundary_lines_land/ne_10m_admin_0_boundary_lines_land.shp", "-select", "featurecla")
ogr(tmp / "adm1.json", raw / "ne_10m_admin_1_states_provinces_lines/ne_10m_admin_1_states_provinces_lines.shp",
    "-select", "adm0_name", "-where", "adm0_name IN ('Canada','United States of America')")
borders = [dict(f, properties={"kind": "country"}) for f in feats(tmp / "adm0.json")]
borders += [dict(f, properties={"kind": "state"}) for f in feats(tmp / "adm1.json")]
save(out / "borders.json", borders)

# Rivers: every HydroRIVERS reach draining 10 km2 or more. The lines follow a 15 arc-second grid, so they are
# simplified, smoothed (two rounds of Chaikin corner cutting; reach ends stay put, so reaches still join), and
# thinned again to about 30 m.
riv_src = next(raw.glob("HydroRIVERS_v10_na_shp/**/HydroRIVERS_v10_na.shp"))
ogr(tmp / "rivers_all.json", riv_src, "-where", "UPLAND_SKM >= 10", "-select",
    "HYRIV_ID,NEXT_DOWN,MAIN_RIV,ORD_STRA,UPLAND_SKM,DIS_AV_CMS", "-simplify", "0.0015", "-explodecollections", prec=5)


def rdp(c, eps):
    """Douglas-Peucker on an array of points (degrees), iterative"""
    keep = np.zeros(len(c), bool)
    keep[[0, -1]] = True
    stack = [(0, len(c) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        seg = c[b] - c[a]
        n = np.hypot(*seg) or 1e-12
        d = np.abs(seg[0] * (c[a + 1:b, 1] - c[a, 1]) - seg[1] * (c[a + 1:b, 0] - c[a, 0])) / n
        k = int(np.argmax(d))
        if d[k] > eps:
            keep[a + 1 + k] = True
            stack += [(a, a + 1 + k), (a + 1 + k, b)]
    return c[keep]


def chaikin(c, n=2):
    c = np.asarray(c, float)
    for _ in range(n):
        if len(c) < 3:
            break
        mid = np.empty((2 * (len(c) - 1), 2))
        mid[0::2] = 0.75 * c[:-1] + 0.25 * c[1:]
        mid[1::2] = 0.25 * c[:-1] + 0.75 * c[1:]
        c = np.vstack([c[:1], mid, c[-1:]])
    return c


# The clip runs after -explodecollections, so a reach cut twice by the box edge comes back as a MultiLineString.
rv = []
for f in feats(tmp / "rivers_all.json"):
    g = f["geometry"]
    if not g or g["type"] not in ("LineString", "MultiLineString"):   # the clip can leave a point on the box edge
        continue
    for part in (g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]):
        rv.append(dict(f, geometry={"type": "LineString",
                                    "coordinates": [[round(x, 5), round(y, 5)] for x, y in rdp(chaikin(part), 0.0004)]}))
by_id = {f["properties"]["HYRIV_ID"]: f for f in rv}
# Every reach with its ids, for the river pulse and the fine tiles (build_pulse.py), outside the folder that ships.
save(tmp / "reaches.json", rv)

# Basins: level 6 as drawn, plus a dissolve to the first four Pfafstetter digits (the main basins) for the divides.
with zipfile.ZipFile(hybas_zip) as zf:
    zf.extractall(tmp / "hybas")
hyb = tmp / "hybas/hybas_na_lev06_v1c.shp"
ogr(tmp / "basins_full.json", hyb, "-select", "HYBAS_ID,PFAF_ID,SUB_AREA,UP_AREA", prec=5)
ogr(tmp / "basins_s.json", hyb, "-simplify", "0.006", "-select", "HYBAS_ID,PFAF_ID")
(tmp / "major.json").unlink(missing_ok=True)
run("ogr2ogr", "-f", "GeoJSON", "-overwrite", "-dialect", "SQLite", "-lco", "COORDINATE_PRECISION=4",
    "-lco", "RFC7946=YES", "-nln", "major", tmp / "major.json", hyb, "-sql",
    "SELECT CAST(PFAF_ID / 100 AS INTEGER) AS pfaf4, ST_Union(geometry) AS geometry, SUM(SUB_AREA) AS area "
    "FROM hybas_na_lev06_v1c GROUP BY CAST(PFAF_ID / 100 AS INTEGER)")
ogr(out / "majors.json", tmp / "major.json", "-simplify", "0.012", "-select", "pfaf4")
# Divides are the edges two main basins share, not their outlines: the outlines would retrace the coast.
# HydroBASINS polygons come from one flow grid, so neighbours share their boundary vertex for vertex.
(tmp / "shared.json").unlink(missing_ok=True)
run("ogr2ogr", "-f", "GeoJSON", "-dialect", "SQLite", "-nln", "shared", tmp / "shared.json", tmp / "major.json", "-sql",
    "SELECT a.pfaf4 AS pa, b.pfaf4 AS pb, CastToMultiLineString(ST_LineMerge(ST_Intersection(ST_Boundary(a.geometry), "
    "ST_Boundary(b.geometry)))) AS geometry FROM major a, major b WHERE a.pfaf4 < b.pfaf4 "
    "AND ST_Intersects(a.geometry, b.geometry) AND a.area >= 3000 AND b.area >= 3000")
ogr(out / "divides.json", tmp / "shared.json", "-simplify", "0.004", "-where", "pa IS NOT NULL")

bfull = [f for f in feats(tmp / "basins_full.json") if f["geometry"]]
grp = lambda f: f["properties"]["PFAF_ID"] // 100   # noqa: E731

# Tones: one of four per main basin, so neighbouring main basins always differ (greedy colouring, most
# neighbours first). Neighbours share boundary vertices.
verts = collections.defaultdict(set)
for f in bfull:
    for p in polys(f["geometry"]):
        for ring in p:
            verts[grp(f)].update((round(x, 4), round(y, 4)) for x, y in ring)
vowner = collections.defaultdict(set)
for k, vs in verts.items():
    for v in vs:
        vowner[v].add(k)
nbr = collections.defaultdict(set)
for ks in vowner.values():
    for a in ks:
        nbr[a] |= ks - {a}
tone = {}
for k in sorted(verts, key=lambda k: -len(nbr[k])):
    used = {tone[n] for n in nbr[k] if n in tone}
    tone[k] = next(t for t in range(8) if t not in used)
bs = [f for f in feats(tmp / "basins_s.json") if f["geometry"]]
save(out / "basins.json", [dict(f, properties={"id": f["properties"]["HYBAS_ID"], "tone": tone.get(grp(f), 0)}) for f in bs])
print("main basins", len(tone), "tones used", max(tone.values()) + 1)

# Basin facts for the click card: heights from the relief, the lowest gauge (by drainage area) and its river,
# or failing a gauge the largest named lake.
to_lcc = Transformer.from_crs("EPSG:4326", PROJ, always_xy=True)


def project_geom(g):
    def pr(ring):
        x, y = to_lcc.transform(*np.asarray(ring, float).T)
        return list(zip(x.tolist(), y.tolist(), strict=True))
    return {"type": "MultiPolygon", "coordinates": [[pr(r) for r in p] for p in polys(g)]}


lab = rfeatures.rasterize(((project_geom(f["geometry"]), i + 1) for i, f in enumerate(bfull)), out_shape=(H, W),
                          transform=from_origin(xmin, ymax, RES, RES), fill=0, dtype="int32")
idx = np.arange(1, len(bfull) + 1)
onland = np.where(land, lab, 0)
zmin = ndimage.minimum(z, onland, idx)
zmax = ndimage.maximum(z, onland, idx)
zmean = ndimage.mean(z, onland, idx)
npx = ndimage.sum(np.ones_like(z), lab, idx)

RIVER_SPLIT = re.compile(r"\s+(?:near|nr|at|above|ab|abv|below|blw|bl|bel|upstream|downstream|outlet|in|from|to)\b.*$", re.I)
ABBR = [(r"\bNf\b", "North Fork"), (r"\bSf\b", "South Fork"), (r"\bMf\b", "Middle Fork"), (r"\bEf\b", "East Fork"),
        (r"\bWf\b", "West Fork"), (r"\bR\b", "River"), (r"\bCr\b", "Creek"), (r"\bCk\b", "Creek")]


def river_name(station):
    """The river in a gauge name: "Nf Skokomish R Bl Staircase Rpds nr Hoodsport, WA" -> "North Fork Skokomish River"."""
    s = re.sub(r",\s*WA$", "", station)
    for a, b in ABBR:
        s = re.sub(a, b, s)
    s = RIVER_SPLIT.sub("", s).strip()
    return s if re.search(r"\b(River|Creek|Brook|Slough|Fork)$", s) else None


gauges = json.load(open(out.parent / "gauges.json"))["gauges"]
gk = lambda g: f"{g['src']}-{g['id']}"   # noqa: E731
# the river of each gauge, for build_pulse.py's gauge-river labels
json.dump({gk(g): river_name(g["name"]) for g in gauges if river_name(g["name"])}, open(tmp / "river_names.json", "w"))
bbox_of = [np.r_[np.min([np.min(np.asarray(p[0]), 0) for p in polys(f["geometry"])], 0),
                 np.max([np.max(np.asarray(p[0]), 0) for p in polys(f["geometry"])], 0)] for f in bfull]
in_basin = collections.defaultdict(list)
for g in gauges:
    for i, f in enumerate(bfull):
        b = bbox_of[i]
        if b[0] <= g["lon"] <= b[2] and b[1] <= g["lat"] <= b[3] and in_poly((g["lon"], g["lat"]), f["geometry"]):
            in_basin[i].append(g)
            break
lake_in = collections.defaultdict(list)
for lk in lake_labels:
    for i, f in enumerate(bfull):
        b = bbox_of[i]
        if b[0] <= lk["lon"] <= b[2] and b[1] <= lk["lat"] <= b[3] and in_poly((lk["lon"], lk["lat"]), f["geometry"]):
            lake_in[i].append(lk)
            break

# Naming a basin without a gauge inside: follow its main river (from the reach that drains the most inside it, up
# the larger branch while inside, and down past the outlet for up to 80 km) and take the river of a gauge on that
# line (within 1.5 km, draining within a factor of 3 of the reach). Failing that, the GeoNames stream whose point
# lies within 1 km of the basin's outlet (GNIS and the Canadian names database place a stream at its mouth).
mids = np.array([f["geometry"]["coordinates"][len(f["geometry"]["coordinates"]) // 2] for f in rv])
streams = [r.rstrip("\n").split("\t") for r in open(raw / "geonames_streams.tsv", encoding="utf-8")]
s_xy = np.array([[float(r[3]), float(r[2])] for r in streams])
up_of = collections.defaultdict(list)
for f in rv:
    up_of[f["properties"]["NEXT_DOWN"]].append(f["properties"]["HYRIV_ID"])
named_g = [(g, river_name(g["name"])) for g in gauges if g.get("area") and river_name(g["name"])]
ng_xy = np.array([[g["lon"], g["lat"]] for g, _ in named_g])


def dist_km(line, x, y):
    return np.hypot((line[:, 0] - x) * 111.32 * np.cos(np.radians(y)), (line[:, 1] - y) * 110.57)


def main_river(i):
    b = bbox_of[i]
    cand = np.nonzero((mids[:, 0] >= b[0]) & (mids[:, 0] <= b[2]) & (mids[:, 1] >= b[1]) & (mids[:, 1] <= b[3]))[0]
    inb = {rv[j]["properties"]["HYRIV_ID"] for j in cand if in_poly(tuple(mids[j]), bfull[i]["geometry"])}
    if not inb:
        return None, None
    outlet = max(inb, key=lambda h: by_id[h]["properties"]["UPLAND_SKM"])
    pts, ups = [], []
    r = outlet
    while r in inb:                     # up the main stem, inside the basin
        c = by_id[r]["geometry"]["coordinates"]
        pts += c
        ups += [by_id[r]["properties"]["UPLAND_SKM"]] * len(c)
        nxt = [u for u in up_of[r] if u in inb]
        r = max(nxt, key=lambda u: by_id[u]["properties"]["UPLAND_SKM"]) if nxt else None
    r, gone = by_id[outlet]["properties"]["NEXT_DOWN"], 0.0
    while r in by_id and gone < 80:     # and down past the outlet
        c = by_id[r]["geometry"]["coordinates"]
        pts += c
        ups += [by_id[r]["properties"]["UPLAND_SKM"]] * len(c)
        gone += float(np.sum(np.hypot(*np.diff(km(c), axis=0).T)))
        r = by_id[r]["properties"]["NEXT_DOWN"]
    line, ups = np.asarray(pts), np.asarray(ups)
    best = None
    near = np.nonzero((ng_xy[:, 0] >= line[:, 0].min() - 0.03) & (ng_xy[:, 0] <= line[:, 0].max() + 0.03)
                      & (ng_xy[:, 1] >= line[:, 1].min() - 0.03) & (ng_xy[:, 1] <= line[:, 1].max() + 0.03))[0]
    for k in near:
        g, nm = named_g[k]
        d = dist_km(line, g["lon"], g["lat"])
        j = int(np.argmin(d))
        if d[j] <= 1.5 and 1 / 3 <= g["area"] / ups[j] <= 3 and (best is None or d[j] < best[0]):
            best = (d[j], nm)
    if best:
        return best[1], "stem"
    ox, oy = by_id[outlet]["geometry"]["coordinates"][-1]
    d = dist_km(s_xy, ox, oy)
    k = int(np.argmin(d))
    return (streams[k][1], "outlet") if d[k] <= 1 else (None, None)


info, groups = {}, collections.defaultdict(lambda: {"a": 0.0, "zmin": 1e9, "zmax": -1e9, "g": None})
for i, f in enumerate(bfull):
    p = f["properties"]
    gs = sorted((g for g in in_basin[i] if g.get("area")), key=lambda g: -g["area"])
    named = [(river_name(g["name"]), g) for g in gs if river_name(g["name"])]
    lk = max(lake_in[i], key=lambda x: x["area"], default=None)
    mr, how = (None, None) if named else main_river(i)
    name, src, gauge = ((named[0][0], "gauge", gk(named[0][1])) if named else (mr, how, None) if mr
                        else (lk["name"], "lake", None) if lk else (None, None, None))
    has = npx[i] > 0 and zmax[i] > -1e8 and np.isfinite(zmax[i]) and zmax[i] > 0
    info[p["HYBAS_ID"]] = {
        "n": name, "src": src, "g": gauge, "ng": len(in_basin[i]), "p": grp(f), "pf": p["PFAF_ID"],
        "a": round(p["SUB_AREA"]), "up": round(p["UP_AREA"]),
        "z": [round(float(zmin[i])), round(float(zmax[i])), round(float(zmean[i]))] if has else None,
        "cov": round(min(1.0, float(npx[i]) * (RES / 1000) ** 2 / p["SUB_AREA"]), 2),
    }
    gr = groups[grp(f)]
    gr["a"] += p["SUB_AREA"]
    if has:
        gr["zmin"], gr["zmax"] = min(gr["zmin"], float(zmin[i])), max(gr["zmax"], float(zmax[i]))
    for g in gs:
        if river_name(g["name"]) and (gr["g"] is None or g["area"] > gr["g"]["area"]):
            gr["g"] = g
big_named = {}
for v in sorted(info.values(), key=lambda v: v["a"]):
    if v["n"]:
        big_named[v["p"]] = v["n"]
json.dump({"basins": info, "groups": {k: {"n": river_name(v["g"]["name"]) if v["g"] else big_named.get(k), "a": round(v["a"]),
                                          "z": [round(v["zmin"]), round(v["zmax"])] if v["zmax"] > -1e8 else None}
                                      for k, v in groups.items()}},
          open(out / "basin_info.json", "w"), separators=(",", ":"))
print("basins", len(info), "named by gauge", sum(v["src"] == "gauge" for v in info.values()),
      "by stem gauge", sum(v["src"] == "stem" for v in info.values()), "by outlet stream", sum(v["src"] == "outlet" for v in info.values()), "by lake", sum(v["src"] == "lake" for v in info.values()), "unnamed", sum(v["n"] is None for v in info.values()))

# ── 5. Labels: rivers traced downstream from a start point; places and peaks ────
# Start points are editorial (where the name should sit), checked on the rendered map. The trace follows
# HydroRIVERS NEXT_DOWN, so the label rides the real line. The page places the name on the straightest part.
# The fifth value is the upland range (km2) the start reach must fall in, so a small river's label cannot snap
# onto the big river beside it (the Chilliwack and the Coquihalla both run within a few km of the Fraser).
BIG = (1500, 1e9)
RIVER_LABELS = [
    ("Fraser", -122.45, 51.25, 140, BIG), ("Thompson", -120.95, 50.62, 90, BIG), ("Columbia", -119.35, 47.6, 150, BIG),
    ("Columbia", -122.6, 46.15, 90, BIG), ("Okanagan", -119.62, 49.0, 90, BIG), ("Kootenay", -116.75, 49.25, 70, BIG),
    ("Skagit", -121.55, 48.53, 55, BIG), ("Snake", -117.05, 46.4, 80, BIG), ("Yakima", -120.48, 46.9, 70, BIG),
    ("Similkameen", -120.25, 49.27, 55, BIG), ("Coquihalla", -121.25, 49.5, 25, (300, 1000)),
    ("Nicola", -120.95, 50.13, 35, BIG), ("Chilliwack", -121.85, 49.1, 22, (300, 1500)),
    ("Nooksack", -122.15, 48.9, 30, BIG), ("Kettle", -118.45, 49.02, 45, BIG),
]


def trace(lon, lat, length_km, upland):
    def d2(f):
        c = np.array(f["geometry"]["coordinates"])
        return np.min((c[:, 0] - lon) ** 2 * np.cos(np.radians(lat)) ** 2 + (c[:, 1] - lat) ** 2)
    big = [f for f in rv if upland[0] <= f["properties"]["UPLAND_SKM"] < upland[1]]
    f, coords, gone = min(big, key=d2), [], 0.0
    while f is not None and gone < length_km and f["properties"]["UPLAND_SKM"] < upland[1]:   # stop at the confluence
        c = f["geometry"]["coordinates"]
        coords.extend(c if not coords else c[1:])
        gone += float(np.sum(np.hypot(*np.diff(km(c), axis=0).T)))
        f = by_id.get(f["properties"]["NEXT_DOWN"])
    return coords


save(out / "rivlabels.json", [{"type": "Feature", "properties": {"name": n},
                               "geometry": {"type": "LineString", "coordinates": [[round(x, 3), round(y, 3)] for x, y in trace(lo, la, d, up)]}}
                              for n, lo, la, d, up in RIVER_LABELS])

# Places: Natural Earth for the cities; the towns that the November 2021 floods made news, entered by hand
# from their gazetteer coordinates (BC Geographical Names), flagged so the page can say so.
ogr(tmp / "places.json", raw / "ne_10m_populated_places_simple/ne_10m_populated_places_simple.shp",
    "-select", "name,scalerank,pop_max", "-where", "scalerank <= 6")
places = [{"name": f["properties"]["name"], "lon": round(f["geometry"]["coordinates"][0], 3),
           "lat": round(f["geometry"]["coordinates"][1], 3), "rank": f["properties"]["scalerank"], "kind": "city"}
          for f in feats(tmp / "places.json")]
HAND = [("Merritt", -120.786, 50.112), ("Princeton", -120.506, 49.459), ("Abbotsford", -122.305, 49.050),
        ("Hope", -121.442, 49.380), ("Sumas", -122.265, 49.000), ("Lytton", -121.581, 50.231)]
have = {p["name"] for p in places}
places += [{"name": n, "lon": lo, "lat": la, "rank": 8, "kind": "town", "hand": True} for n, lo, la in HAND if n not in have]
# Peaks: GeoNames summits with a height, shown by isolation (the distance to the nearest higher named summit),
# so each range keeps its high points and more appear as you zoom in. The six volcanoes stay at every zoom.
PEAKS = [("Mount Rainier", -121.760, 46.853, 4392), ("Mount Baker", -121.814, 48.777, 3286),
         ("Mount Adams", -121.491, 46.202, 3743), ("Glacier Peak", -121.114, 48.112, 3213),
         ("Mount St. Helens", -122.194, 46.191, 2549), ("Mount Garibaldi", -123.005, 49.851, 2678)]
places += [{"name": n, "lon": lo, "lat": la, "elev": e, "kind": "peak", "hand": True, "minK": 1} for n, lo, la, e in PEAKS]
rows = [r.rstrip("\n").split("\t") for r in open(raw / "geonames_peaks.tsv", encoding="utf-8")]
# GeoNames files some ranges and plateaus as mountains ("Cantilever Range"); summits only
NOT_A_SUMMIT = re.compile(r"\b(Range|Ranges|Highland|Highlands|Mountains|Plateau|Hills|Group|Massif|Icefield|Ridge)$")
rows = [(r[1], float(r[3]), float(r[2]), int(r[7])) for r in rows if r[7] and not NOT_A_SUMMIT.search(r[1])]
plon, plat, pel = (np.array([r[k] for r in rows], float) for k in (1, 2, 3))
la_r, lo_r = np.radians(plat), np.radians(plon)
iso = np.full(len(rows), 9999.0)
for i in range(len(rows)):
    hi = pel > pel[i]
    if hi.any():
        a = np.sin((la_r[hi] - la_r[i]) / 2) ** 2 + np.cos(la_r[i]) * np.cos(la_r[hi]) * np.sin((lo_r[hi] - lo_r[i]) / 2) ** 2
        iso[i] = 2 * 6371.0 * np.arcsin(np.sqrt(a)).min()
TIERS = [(80, 1), (40, 2), (20, 3), (10, 4.5)]   # isolation (km), zoom it shows from
hand_xy = np.array([[p[1], p[2]] for p in PEAKS])
for (n, lo, la, e), d in zip(rows, iso, strict=True):
    mk = next((k for t, k in TIERS if d >= t), None)
    if mk is None or np.min(np.hypot((hand_xy[:, 0] - lo) * np.cos(np.radians(la)), hand_xy[:, 1] - la)) < 0.03:
        continue
    places.append({"name": n, "lon": round(lo, 3), "lat": round(la, 3), "elev": e, "kind": "peak", "minK": mk})
json.dump(places, open(out / "places.json", "w"), separators=(",", ":"))
print("peaks by tier", collections.Counter(p.get("minK") for p in places if p["kind"] == "peak"))


def coarsen(path, dp=3):
    fc = json.load(open(path))
    def r(c):
        return [round(c[0], dp), round(c[1], dp)] if isinstance(c[0], (int, float)) else [r(x) for x in c]
    fc["features"] = [f for f in fc["features"] if f["geometry"] and "coordinates" in f["geometry"]]   # a clip can leave a feature empty
    for f in fc["features"]:
        f["geometry"]["coordinates"] = r(f["geometry"]["coordinates"])
    json.dump(fc, open(path, "w"), separators=(",", ":"))


for name in ("basins.json", "majors.json", "divides.json", "borders.json", "urban.json"):
    coarsen(out / name)
coarsen(out / "land.json", 4)   # the coast keeps ~10 m, for the closest zooms
for old in ("rivers.json",):
    (out / old).unlink(missing_ok=True)

# ── 6. Meta ──────────────────────────────────────────────────────────────────────
meta = {
    "proj": {"parallels": [46, 52], "rotate": [122, 0], "R": R, "proj4": PROJ},
    "image": {"xmin": xmin, "ymin": ymin, "xmax": xmax, "ymax": ymax, "width": W, "height": H, "res": RES},
    "bbox": BBOX, "zExag": Z_EXAG, "disBreaks": DIS_BREAKS[:-1], "tints": TINTS, "sources": SOURCES,
}
json.dump(meta, open(out / "meta.json", "w"), indent=1)
sizes = {p.name: p.stat().st_size // 1024 for p in sorted(out.iterdir())}
print("reaches", len(rv), "| lakes", len(lakes), "| lake labels", len(lake_labels), "| places", len(places))
print("sizes KB", sizes)
