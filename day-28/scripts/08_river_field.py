"""Day 28, S1/S4: the river field the finger reads on land.

On a 0.01-degree grid over the basin: the nearest channel (HydroRIVERS reaches with upstream area >= 50 km2),
the distance to it, its upstream area, and the river system it belongs to (the inflow reach it drains to).
Each system is matched to the gauge on it with the largest upstream area (a gauge lies on a system when its
nearest channel within 3 km belongs to it); systems with no gauge borrow the daily relative change of the
nearest gauged system. Output is what the page samples: compact uint8/uint16 arrays plus a JSON of systems.

Usage: python3 -I 08_river_field.py <datastore day28 dir>
Outputs: derived/river_field.npz, derived/river_systems.json
"""
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio.features
from rasterio.transform import from_origin
from scipy import ndimage
from shapely.geometry import Point

D = Path(sys.argv[1])
OUT = D / "derived"
RES = 0.01
W, S, E, N = -93.25, 45.70, -83.15, 50.80
nx, ny = int(round((E - W) / RES)), int(round((N - S) / RES))
tr = from_origin(W, N, RES, RES)

rv = gpd.read_file(OUT / "superior_basin.gpkg", layer="rivers")
inflow = gpd.read_file(OUT / "superior_basin.gpkg", layer="inflows")
basin = gpd.read_file(OUT / "superior_basin.gpkg", layer="basin").geometry.iloc[0]
lake = gpd.read_file(OUT / "superior_basin.gpkg", layer="lake").geometry.iloc[0]

# system id for every reach: walk downstream to an inflow reach
nd = dict(zip(rv.HYRIV_ID, rv.NEXT_DOWN))
inflow_ids = list(inflow.sort_values("UPLAND_SKM", ascending=False).HYRIV_ID)
sys_of_inflow = {h: k + 1 for k, h in enumerate(inflow_ids)}
system = {}
for h in rv.HYRIV_ID:
    path, x = [], h
    while x and x not in sys_of_inflow and x not in system and len(path) < 5000:
        path.append(x)
        x = nd.get(x, 0)
    sid = sys_of_inflow.get(x, system.get(x, 0))
    for p in path:
        system[p] = sid
    if h in sys_of_inflow:
        system[h] = sys_of_inflow[h]
rv["system"] = rv.HYRIV_ID.map(system).fillna(0).astype(int)
land_rv = rv[(rv.system > 0) & (rv.UPLAND_SKM >= 50)]
print(f"reaches >= 50 km2 on land systems: {len(land_rv):,}; systems: {land_rv.system.nunique()}")

# rasterise channels by reach index, then nearest-channel transform
idx = np.arange(1, len(land_rv) + 1)
ch = rasterio.features.rasterize(zip(land_rv.geometry, idx), out_shape=(ny, nx), transform=tr, fill=0,
                                 all_touched=True, dtype="int32")
dist, (ii, jj) = ndimage.distance_transform_edt(ch == 0, sampling=(RES * 111.2, RES * 111.2 * np.cos(np.radians(48.2))),
                                                return_indices=True)
near = ch[ii, jj]
up = land_rv.UPLAND_SKM.to_numpy()[near - 1]
sy = land_rv.system.to_numpy()[near - 1]
inb = rasterio.features.rasterize([(basin, 1)], out_shape=(ny, nx), transform=tr, fill=0, dtype="uint8").astype(bool)
inl = rasterio.features.rasterize([(lake, 1)], out_shape=(ny, nx), transform=tr, fill=0, dtype="uint8").astype(bool)
land = inb & ~inl
dist_u8 = np.where(land, np.clip(np.round(dist / 0.1), 0, 254), 255).astype("u1")          # 100 m steps, 255 = off land
up_u8 = np.where(land, np.clip(np.round(np.log10(np.maximum(up, 1)) / np.log10(30000) * 254), 0, 254), 255).astype("u1")
sys_u16 = np.where(land, sy, 0).astype("u2")
print(f"grid {nx} x {ny}; land cells {land.sum():,}; median distance to channel {np.median(dist[land]):.1f} km, p95 {np.percentile(dist[land], 95):.1f} km")

# gauges onto systems
gs = defaultdict(dict)
meta = {}
with open(OUT / "gauges.csv") as fh:
    for r in csv.DictReader(fh):
        k = (r["agency"], r["station"])
        gs[k][r["date"]] = (float(r["q_m3s"]), r["flags"])
        meta[k] = (r["name"], float(r["lat"]), float(r["lon"]))
gauge_sys = {}
for k, (name, la, lo) in meta.items():
    j, i = int((lo - W) / RES), int((N - la) / RES)
    if 0 <= i < ny and 0 <= j < nx and land[i, j] and dist[i, j] <= 3.0:
        gauge_sys[k] = (int(sy[i, j]), float(up[i, j]))
dates = [f"2026-03-{d:02d}" for d in range(1, 32)] + [f"2026-04-{d:02d}" for d in range(1, 5)]
systems = {}
for k, (s_id, upa) in gauge_sys.items():
    if s_id not in systems or upa > systems[s_id]["upland_km2"]:
        q = [gs[k].get(d, (None, ""))[0] for d in dates]
        base = [gs[k].get(d, (None, ""))[0] for d in (f"2026-02-{x}" for x in range(20, 29))]
        base = [b for b in base if b]
        systems[s_id] = dict(gauge=f"{k[0]} {k[1]}", name=meta[k][0], upland_km2=upa,
                             q=q, q_ref=float(np.median(base)) if base else None,
                             flags=[gs[k].get(d, (None, ""))[1] for d in dates])
print(f"gauges on a land system within 3 km: {len(gauge_sys)} of {len(meta)}; systems with a gauge: {len(systems)}")
# ungauged systems borrow the nearest gauged system's series (by inflow mouth distance)
mouths = {sys_of_inflow[h]: Point(g.coords[-1]) for h, g in zip(inflow.HYRIV_ID, inflow.geometry)}
gauged = list(systems)
borrow = {}
for s_id, pt in mouths.items():
    if s_id in systems:
        continue
    borrow[s_id] = min(gauged, key=lambda g: pt.distance(mouths[g]) if g in mouths else 1e9)
names = {sys_of_inflow[h]: dict(upland_km2=float(u), mouth=[round(g.coords[-1][0], 3), round(g.coords[-1][1], 3)])
         for h, u, g in zip(inflow.HYRIV_ID, inflow.UPLAND_SKM, inflow.geometry)}
json.dump(dict(dates=dates, gauged=systems, borrow=borrow, systems=names), open(OUT / "river_systems.json", "w"))
np.savez_compressed(OUT / "river_field.npz", dist_100m=dist_u8, upland_log=up_u8, system=sys_u16,
                    west=W, north=N, res=RES)
for s_id in sorted(systems, key=lambda s: -systems[s]["upland_km2"])[:12]:
    v = systems[s_id]
    q = [x for x in v["q"] if x is not None]
    print(f"  system {s_id:4d} {v['name'][:36]:36s} gauge upland {v['upland_km2']:8,.0f}  Q 1 Mar..4 Apr {min(q):7.1f}..{max(q):7.1f}")
