"""Day 28, S1: land relief for the basin from the Copernicus DEM GLO-90 (AWS open data, 1-degree COG tiles).

Fetches every tile in the page frame (since 11-27; first run took only the basin's tiles; tiles over open
water do not exist and are skipped), then mosaics them to one GeoTIFF in EPSG:4326 at the native 3 arc-second spacing.
Licence: Copernicus DEM, (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018, provided under
COPERNICUS by the European Union and ESA; all rights reserved; free use with attribution.

Usage: python3 -I 05_dem.py <datastore day28 dir>
"""
import math
import sys
import urllib.error
import urllib.request
from pathlib import Path

import geopandas as gpd
import rasterio
from rasterio.merge import merge

D = Path(sys.argv[1])
TILES = D / "raw" / "glo90"
TILES.mkdir(parents=True, exist_ok=True)
basin = gpd.read_file(D / "derived" / "superior_basin.gpkg", layer="basin").geometry.iloc[0]
minx, miny, maxx, maxy = -93.25, 45.70, -83.15, 50.80  # the page frame, so the ghost land outside the basin has relief too
got, missing = [], 0
for lat in range(math.floor(miny), math.ceil(maxy)):
    for lon in range(math.floor(minx), math.ceil(maxx)):
        name = f"Copernicus_DSM_COG_30_N{lat:02d}_00_W{-lon:03d}_00_DEM"
        f = TILES / f"{name}.tif"
        if not f.exists():
            url = f"https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"
            try:
                urllib.request.urlretrieve(url, f)
            except urllib.error.HTTPError as e:
                if e.code in (403, 404):  # no tile: open water
                    missing += 1
                    continue
                raise
        got.append(f)
print(f"tiles {len(got)}, absent (water) {missing}")
srcs = [rasterio.open(f) for f in got]
mos, tr = merge(srcs)
prof = srcs[0].profile | dict(height=mos.shape[1], width=mos.shape[2], transform=tr, driver="GTiff",
                              compress="deflate", predictor=3, tiled=True, blockxsize=512, blockysize=512, BIGTIFF="IF_SAFER")
out = D / "derived" / "dem_glo90.tif"
with rasterio.open(out, "w", **prof) as dst:
    dst.write(mos)
print(f"wrote {out} {mos.shape[2]} x {mos.shape[1]}; elevation {float(mos.min()):.0f} to {float(mos.max()):.0f} m")
