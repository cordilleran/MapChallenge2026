"""Day 28, S2: lake regions as sub-basins and bays cut along sills of the lake floor (D416), on the GLSEA grid.

Method: the NOAA NCEI Lake Superior bathymetry (3 arc-second, metres relative to lake level, lake < 0) is
averaged onto the GLSEA grid. Seeds are placed at named basins and bays. Each lake cell joins the seed it can
reach most cheaply *through water* (land blocks), where crossing a cell costs 1 + BETA x shallowness
(shallowness = 1 - depth / 400 m), so regions meet on shallow sills and at bay mouths between peninsulas and
islands, never on a line of longitude. (A pure depth watershed was tried first and failed: a bay floor rises
from its basin with no sill, so the deep seeds took the bays; the 1-cell Whitefish Bay showed it.) Each region is then checked for size (GLSEA cells)
and freeze and breakup timing over the whole 2025-26 season (first and last day with region mean ice >= 30 %).

Usage: python3 -I 07_regions_bench.py <datastore day28 dir> <sonification raw icecover dir> <bathymetry tif> <set>
  set: "eight" (Fable's eight) or "eleven" (adds Black Bay, Isle Royale and Michipicoten as their own regions, O12)
Outputs: derived/regions_<set>.npz (label grid), derived/regions_<set>.csv, derived/regions_<set>_2apr.png
"""
import csv
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import netCDF4 as nc
import numpy as np
import rasterio
from rasterio.enums import Resampling
from scipy import ndimage
from skimage.graph import MCP_Geometric

BETA = float(sys.argv[5]) if len(sys.argv) > 5 else 4.0

D, RAWI, BATHY, SET = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]
OUT = D / "derived"

SEEDS = {  # name: (lon, lat), west to east
    "Western Arm": (-91.30, 47.05),
    "Apostle Islands shelf": (-90.60, 46.98),
    "Thunder Bay": (-89.00, 48.35),
    "Black Bay": (-88.40, 48.62),
    "Nipigon Bay": (-87.95, 48.90),
    "Isle Royale shoals": (-88.60, 48.20),
    "Keweenaw Bay": (-88.35, 46.88),
    "Central basin": (-87.60, 47.70),
    "Eastern basin": (-86.20, 47.30),
    "Michipicoten": (-85.20, 47.85),
    "Whitefish Bay": (-84.80, 46.68),
}
if SET == "eight":
    for k in ("Black Bay", "Isle Royale shoals", "Michipicoten"):
        SEEDS.pop(k)
    SEEDS["Nipigon and Black Bay"] = SEEDS.pop("Nipigon Bay")

f = nc.Dataset(RAWI / "sup_ice_wy2526.nc")
t = f["time"]
dates = [str(x)[:10] for x in nc.num2date(t[:], t.units)]
ice = np.ma.filled(f["ice_concentration"][:].astype("f4"), np.nan)
lat, lon = np.asarray(f["latitude"][:]), np.asarray(f["longitude"][:])
lake = np.isfinite(ice).all(axis=0)

# bathymetry averaged onto the GLSEA grid
with rasterio.open(BATHY) as r:
    b = r.read(1, out_shape=(r.height // 17, r.width // 17), resampling=Resampling.average).astype("f4")
    b[b <= -9990] = np.nan
    tr = r.transform * r.transform.scale(r.width / b.shape[1], r.height / b.shape[0])
LON, LAT = np.meshgrid(lon, lat)
col = ((LON - tr.c) / tr.a).astype(int).clip(0, b.shape[1] - 1)
row = ((LAT - tr.f) / tr.e).astype(int).clip(0, b.shape[0] - 1)
depth = b[row, col]
depth = np.where(lake & np.isfinite(depth), np.minimum(depth, -0.5), np.nan)
print(f"depth on grid: {np.nanmin(depth):.0f} to {np.nanmax(depth):.0f} m; lake cells without depth {int((lake & np.isnan(depth)).sum())}")
depth = np.where(lake & np.isnan(depth), -5.0, depth)

# weighted geodesic regions through water
shallow = np.clip(1 + depth / 400.0, 0, 1)
step = np.where(lake, 1 + BETA * shallow, np.inf)
names = list(SEEDS)
costs = []
for n in names:
    x, y = SEEDS[n]
    i, j = int(np.argmin(abs(lat - y))), int(np.argmin(abs(lon - x)))
    if not lake[i, j]:  # snap to the nearest lake cell
        ii, jj = np.nonzero(lake)
        k = int(np.argmin((ii - i) ** 2 + (jj - j) ** 2))
        print(f"  seed {n} snapped {np.hypot(ii[k]-i, jj[k]-j):.1f} cells to water")
        i, j = int(ii[k]), int(jj[k])
    c, _ = MCP_Geometric(np.where(np.isfinite(step), step, 1e9)).find_costs([(i, j)])
    costs.append(np.where(lake, c, np.inf))
lab = (np.argmin(np.stack(costs), axis=0) + 1).astype(np.int16)
lab[~lake] = 0

i_apr = dates.index("2026-04-02")
rows = []
for k, n in enumerate(names, start=1):
    m = lab == k
    series = np.nanmean(ice[:, m], axis=1)
    on = next((dates[d] for d in range(len(dates)) if series[d] >= 30), "never")
    off = next((dates[d] for d in range(len(dates) - 1, -1, -1) if series[d] >= 30), "never")
    rows.append(dict(region=n, cells=int(m.sum()), km2=round(float(m.sum()) * 1.56 * 1.04), mean_depth_m=round(float(-np.nanmean(depth[m])), 0),
                     max_depth_m=round(float(-np.nanmin(depth[m])), 0), ice_on_30=on, ice_off_30=off,
                     peak_ice=round(float(np.nanmax(series)), 1), ice_2apr=round(float(series[i_apr]), 1)))
with open(OUT / f"regions_{SET}_b{BETA:g}.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)
for r in rows:
    print(f"  {r['region']:24s} cells {r['cells']:6d}  depth mean {r['mean_depth_m']:4.0f} max {r['max_depth_m']:4.0f}  "
          f"ice>=30% {r['ice_on_30']} to {r['ice_off_30']}  peak {r['peak_ice']:5.1f}  2 Apr {r['ice_2apr']:5.1f}")
TAG = f"{SET}_b{BETA:g}"
np.savez_compressed(OUT / f"regions_{TAG}.npz", labels=lab, names=np.array(names), lat=lat, lon=lon)

fig, ax = plt.subplots(figsize=(14, 5.6), dpi=110)
ext = [lon[0], lon[-1], lat[0], lat[-1]]
ax.set_facecolor("#c8b48a")  # land: tan, so white reads only as ice
ax.imshow(np.where(lake, ice[i_apr], np.nan), origin="lower", extent=ext, cmap="Greys_r", vmin=0, vmax=100, aspect=1 / np.cos(np.radians(47.6)))
edges = (ndimage.grey_dilation(lab, 3) != ndimage.grey_erosion(lab, 3)) & lake
ax.imshow(np.where(edges, 1, np.nan), origin="lower", extent=ext, cmap="autumn", aspect=1 / np.cos(np.radians(47.6)))
for k, (x, y) in enumerate(SEEDS.values(), start=1):
    ax.text(x, y, names[k - 1], fontsize=7, ha="center", color="tab:red")
ax.set_title(f"Regions ({SET}, beta {BETA:g}), cut along sills of the lake floor, over GLSEA ice on 2 April 2026 (white = ice)")
fig.tight_layout()
fig.savefig(OUT / f"regions_{TAG}_2apr.png")
print("wrote", OUT / f"regions_{TAG}_2apr.png")
