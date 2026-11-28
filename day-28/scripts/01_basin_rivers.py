"""Day 28, S1: the Lake Superior basin and its rivers from HydroSHEDS (one cross-border source, D418).

Basin: every HydroBASINS level-6 unit upstream of (and including) the unit that holds Lake Superior's
outlet to the St. Marys River, traced by NEXT_DOWN. Rivers: HydroRIVERS reaches inside the basin.
The Long Lac and Ogoki diversions are not in HydroSHEDS topology; they are added later as drawn lines.

Usage: python3 -I 01_basin_rivers.py <datastore day28 dir>
"""
import sys
from pathlib import Path

import geopandas as gpd
from shapely.geometry import Point

D = Path(sys.argv[1])
EX, OUT = D / "extract", D / "derived"
OUT.mkdir(exist_ok=True)

hb = gpd.read_file(EX / "hybas" / "hybas_na_lev06_v1c.shp")
# a point on the lake just above the outlet (Whitefish Bay, west of Gros Cap)
outlet_pt = Point(-84.75, 46.55)
start = hb[hb.contains(outlet_pt)]
assert len(start) == 1, f"outlet point in {len(start)} units"
up = {}
for hid, nd in zip(hb.HYBAS_ID, hb.NEXT_DOWN):
    up.setdefault(nd, []).append(hid)
keep, stack = set(), [int(start.HYBAS_ID.iloc[0])]
while stack:
    h = stack.pop()
    if h in keep:
        continue
    keep.add(h)
    stack.extend(up.get(h, []))
basin_units = hb[hb.HYBAS_ID.isin(keep)].copy()
basin = basin_units.dissolve()[["geometry"]]
area_units = basin_units.to_crs("ESRI:102008").area.sum() / 1e6
print(f"units {len(basin_units)}; basin area {area_units:,.0f} km2 (HydroBASINS SUB_AREA sum {basin_units.SUB_AREA.sum():,.0f})")
print("bounds", [round(b, 3) for b in basin.total_bounds])
basin_units.to_file(OUT / "superior_basin.gpkg", layer="units", driver="GPKG")
basin.to_file(OUT / "superior_basin.gpkg", layer="basin", driver="GPKG")

minx, miny, maxx, maxy = basin.total_bounds
rv = gpd.read_file(EX / "rivers" / "HydroRIVERS_v10_na_shp" / "HydroRIVERS_v10_na.shp", bbox=(minx, miny, maxx, maxy))
rv = gpd.sjoin(rv, basin, predicate="intersects", how="inner").drop(columns="index_right")
print(f"river reaches {len(rv):,}; ORD_STRA max {rv.ORD_STRA.max()}; UPLAND_SKM max {rv.UPLAND_SKM.max():,.0f}")
rv.to_file(OUT / "superior_basin.gpkg", layer="rivers", driver="GPKG")
mouths = rv[rv.ENDORHEIC.eq(0) & rv.NEXT_DOWN.eq(0) | ~rv.NEXT_DOWN.isin(rv.HYRIV_ID)]
big = mouths.sort_values("UPLAND_SKM", ascending=False).head(15)
print("largest inflows (upstream km2, mean flow m3/s):")
for _, r in big.iterrows():
    c = r.geometry.coords[-1]
    print(f"  {r.UPLAND_SKM:9,.0f}  {r.DIS_AV_CMS:7.1f}  at {c[1]:.3f}N {c[0]:.3f}E")
