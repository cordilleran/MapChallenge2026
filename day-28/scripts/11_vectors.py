"""Day 28, S3/S5: the drawn vectors and the place list, in the page's lon/lat (the page projects them).

- rivers.json: HydroRIVERS reaches with upstream area >= 300 km2 on land systems, simplified, as
  [system, log-upland 0..1, flat [lon, lat, ...]] rows; widths and "rising" come from the page.
- outline.json: the basin outline and the lake shore (simplified rings).
- places.json: the named places a TalkBack user can step through (regions at the lake cell nearest their seed, the main
  river mouths, the ice edge is computed by the page per day). Coordinates only; text is in the page.
- diversions: the Long Lac and Ogoki diversions (Long Lake to the Aguasabon River near Terrace Bay; the Ogoki
  River at Waboose Dam to Lake Nipigon via Summit Creek) are held out until their lines are traced from a source (D432).

Usage: python3 -I 11_vectors.py <datastore day28 dir> <out dir (site/day28/data)>
"""
import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np

D, OUT = Path(sys.argv[1]), Path(sys.argv[2])
G = D / "derived" / "superior_basin.gpkg"
rv = gpd.read_file(G, layer="rivers")
sysmap = json.load(open(D / "derived" / "river_systems.json"))
inflow = gpd.read_file(G, layer="inflows").sort_values("UPLAND_SKM", ascending=False)

# system ids as in 08 (inflows ordered by upstream area)
sys_of_inflow = {h: k + 1 for k, h in enumerate(inflow.HYRIV_ID)}
nd = dict(zip(rv.HYRIV_ID, rv.NEXT_DOWN))
def system_of(h):
    seen = 0
    while h and h not in sys_of_inflow and seen < 5000:
        h, seen = nd.get(h, 0), seen + 1
    return sys_of_inflow.get(h, 0)
big = rv[rv.UPLAND_SKM >= 300].copy()
big["system"] = [system_of(h) for h in big.HYRIV_ID]
big = big[big.system > 0]
big["geometry"] = big.geometry.simplify(0.004)
rows = []
for s, u, g in zip(big.system, big.UPLAND_SKM, big.geometry):
    c = np.round(np.asarray(g.coords), 3).ravel().tolist()
    rows.append([int(s), round(float(np.log10(u) / np.log10(30000)), 3), c])
json.dump(rows, open(OUT / "rivers.json", "w"), separators=(",", ":"))

basin = gpd.read_file(G, layer="basin").geometry.iloc[0].simplify(0.01)
lake = gpd.read_file(G, layer="lake").geometry.iloc[0].simplify(0.01)
def rings(geom):
    polys = getattr(geom, "geoms", [geom])
    return [np.round(np.asarray(p.exterior.coords), 3).ravel().tolist() for p in polys if p.area > 0.002]
json.dump(dict(basin=rings(basin), lake=rings(lake),
               diversions=[]),  # held until their coordinates are checked against a source (D432)
          open(OUT / "outline.json", "w"), separators=(",", ":"))

reg = np.load(D / "derived" / "regions_eleven_b8.npz")
seeds = {"Western Arm": (-91.30, 47.05), "Apostle Islands shelf": (-90.60, 46.98), "Thunder Bay": (-89.00, 48.35),
         "Black Bay": (-88.40, 48.62), "Nipigon Bay": (-87.95, 48.90), "Isle Royale shoals": (-88.60, 48.20),
         "Keweenaw Bay": (-88.35, 46.88), "Central basin": (-87.60, 47.70), "Eastern basin": (-86.20, 47.30),
         "Michipicoten": (-85.20, 47.85), "Whitefish Bay": (-84.80, 46.68)}
gauged = sysmap["gauged"]
mouths = []
for s, v in sysmap["systems"].items():
    if v["upland_km2"] >= 1500:
        g = gauged.get(s)
        mouths.append(dict(system=int(s), lon=v["mouth"][0], lat=v["mouth"][1], upland_km2=round(v["upland_km2"]),
                           gauge=g["name"].title() if g else None))
mouths.sort(key=lambda m: m["lon"])
# each region's place point: the region's lake cell nearest its seed, at least 2 cells from the region's edge
# (the most interior cell was tried first and put "Thunder Bay" 80 km offshore, since that region runs far out)
from scipy import ndimage  # noqa: E402
lab, rlat, rlon = reg["labels"], reg["lat"], reg["lon"]
names = [str(n) for n in reg["names"]]
pts = []
LA, LO = np.meshgrid(rlat, rlon, indexing="ij")
for k, n in enumerate(names, start=1):
    m = lab == k
    inner = ndimage.distance_transform_edt(m) >= 2
    if not inner.any():
        inner = m
    d2 = np.where(inner, (LO - seeds[n][0]) ** 2 * np.cos(np.radians(48)) ** 2 + (LA - seeds[n][1]) ** 2, np.inf)
    i, j = np.unravel_index(np.argmin(d2), d2.shape)
    pts.append(dict(name=n, lon=round(float(rlon[j]), 3), lat=round(float(rlat[i]), 3)))
    print(f"  place {n:22s} {rlon[j]:.3f} {rlat[i]:.3f} (seed {seeds[n][0]}, {seeds[n][1]})")
json.dump(dict(regions=pts, mouths=mouths),
          open(OUT / "places.json", "w"), separators=(",", ":"))
for p in ("rivers.json", "outline.json", "places.json"):
    print(p, f"{(OUT / p).stat().st_size / 1e3:.0f} KB")
print(f"river reaches drawn {len(rows):,}; mouths listed {len(mouths)}")
for m in mouths:
    print("  ", m)
