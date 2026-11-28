"""Day 28, S1: the lake grid (GLSEA ice and surface temperature, 1 March to 4 April 2026), the lake
polygon from that grid, and the river inflows (HydroRIVERS reaches that end where the network enters the lake).

Inputs: the season NetCDFs fetched for the Superior piece (NOAA GLERL / CoastWatch Great Lakes Node ERDDAP,
GL_Ice_Concentration_GCS and GLSEA_ACSPO_GCS), and 01's basin and rivers.
Outputs (derived/): lake_fields.npz (ice uint8 %, sst int16 degC x100, dates, lat, lon), superior_basin.gpkg
layers 'lake' and 'inflows'.

Usage: python3 -I 02_lake_ice_inflows.py <datastore day28 dir> <sonification raw icecover dir>
"""
import sys
from pathlib import Path

import geopandas as gpd
import netCDF4 as nc
import numpy as np
import rasterio.features
from rasterio.transform import from_origin
from shapely.geometry import shape

D, RAW = Path(sys.argv[1]), Path(sys.argv[2])
OUT = D / "derived"
T0, T1 = "2026-03-01", "2026-04-04"


def load(path, var):
    f = nc.Dataset(path)
    t = f["time"]
    ds = [str(x)[:10] for x in nc.num2date(t[:], t.units)]
    i0, i1 = ds.index(T0), ds.index(T1) + 1
    a = np.ma.filled(f[var][i0:i1].astype("f4"), np.nan)
    return a, ds[i0:i1], np.asarray(f["latitude"][:]), np.asarray(f["longitude"][:])


ice, dates, lat, lon = load(RAW / "sup_ice_wy2526.nc", "ice_concentration")
sst, sdates, slat, slon = load(RAW / "sup_sst_wy2526.nc", "sst")
assert dates == sdates and np.allclose(lat, slat) and np.allclose(lon, slon), "ice and sst grids differ"
print(f"{len(dates)} days {dates[0]}..{dates[-1]}; grid {ice.shape[1:]}; dlat {lat[1]-lat[0]:.5f} dlon {lon[1]-lon[0]:.5f}")
lake = np.isfinite(ice).all(axis=0)
print(f"lake cells {lake.sum():,}; ice NaN inside lake {np.isnan(ice[:, lake]).sum()}; sst NaN inside lake {np.isnan(sst[:, lake]).sum()}")
print(f"ice range {np.nanmin(ice):.0f}..{np.nanmax(ice):.0f}; sst range {np.nanmin(sst):.2f}..{np.nanmax(sst):.2f}")
np.savez_compressed(OUT / "lake_fields.npz",
                    ice=np.where(lake, np.nan_to_num(ice), 255).clip(0, 255).astype("u1"),
                    sst=np.where(lake, np.round(np.nan_to_num(sst) * 100), -32768).astype("i2"),
                    dates=np.array(dates), lat=lat, lon=lon)

# lake polygon from the grid (lat ascending -> flip for a north-up raster)
dlat, dlon = float(lat[1] - lat[0]), float(lon[1] - lon[0])
flip = lat[0] < lat[-1]
m = lake[::-1] if flip else lake
tr = from_origin(lon[0] - dlon / 2, (lat.max() if flip else lat[0]) + abs(dlat) / 2, dlon, abs(dlat))
polys = [shape(g) for g, v in rasterio.features.shapes(m.astype("u1"), mask=m, transform=tr) if v == 1]
lk = gpd.GeoDataFrame(geometry=polys, crs="EPSG:4326").dissolve()
lk_area = lk.to_crs("ESRI:102008").area.sum() / 1e6
print(f"lake polygon {lk_area:,.0f} km2 (published surface about 82,100 km2)")
lk.to_file(OUT / "superior_basin.gpkg", layer="lake", driver="GPKG")

rv = gpd.read_file(OUT / "superior_basin.gpkg", layer="rivers")
inlake = gpd.sjoin(rv[["HYRIV_ID", "geometry"]].assign(geometry=rv.geometry.representative_point()),
                   lk, predicate="within").HYRIV_ID
lake_ids = set(inlake)
land = rv[~rv.HYRIV_ID.isin(lake_ids)]
inflow = land[land.NEXT_DOWN.isin(lake_ids)]
# drop re-entries: a land reach fed (anywhere upstream) by a lake reach left the lake past an island or the
# grid's coastline and comes back; and the outlet (the St. Marys, fed by the whole basin)
ups = {}
for hid, nd in zip(rv.HYRIV_ID, rv.NEXT_DOWN):
    ups.setdefault(nd, []).append(hid)
upl = dict(zip(rv.HYRIV_ID, rv.UPLAND_SKM))
def fed_by_lake(h):
    """True when lake reaches upstream carry more than half of this reach's upstream area (a re-entry);
    a short coastal reach misread as lake does not drop a whole river."""
    stack, seen, lake_up = list(ups.get(h, [])), set(), 0.0
    while stack:
        x = stack.pop()
        if x in seen:
            continue
        seen.add(x)
        if x in lake_ids:
            lake_up = max(lake_up, upl[x])
            continue
        stack.extend(ups.get(x, []))
    return lake_up > 0.5 * upl[h]
n0 = len(inflow)
inflow = inflow[[not fed_by_lake(h) for h in inflow.HYRIV_ID]].sort_values("UPLAND_SKM", ascending=False)
print(f"re-entries and outlet dropped: {n0 - len(inflow)}")
print(f"reaches on the lake {len(lake_ids):,}; inflow reaches {len(inflow):,}; upland sum {inflow.UPLAND_SKM.sum():,.0f} km2")
for _, r in inflow.head(16).iterrows():
    x, y = r.geometry.coords[-1]
    print(f"  {r.UPLAND_SKM:8,.0f} km2  {r.DIS_AV_CMS:6.1f} m3/s  {y:.3f}N {x:.3f}E")
inflow.to_file(OUT / "superior_basin.gpkg", layer="inflows", driver="GPKG")
