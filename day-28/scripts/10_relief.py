"""Day 28, S3 (stand-in until the Blender render): one static relief picture of the basin and the lake in the
Superior piece's winter palette, in the page projection, plus the basin mask the page uses.

Projection (the page's too): x = (lon - W) * cos(48.2 deg), y = N - lat, scaled to the image; W, S, E, N = -93.25, 45.70, -83.15, 50.80.
Land: Copernicus GLO-90 heights minus lake level (183.2 m). Lake: NOAA NCEI bathymetry (lake < 0).
Colour: `superior_palette.py` palette C from the Superior piece; multidirectional hillshade; land outside the
basin fades toward ghost grey (heritage rule: no new hues). The land is drawn at lower contrast than the lake,
and the page says so.

Set DAY28_EXPORT=<file.npz> to also write heights and unshaded colours for the Blender render (12_relief_blender.py).

Usage: python3 -I 10_relief.py <datastore day28 dir> <bathymetry tif> <palette dir> <out dir (site/day28/img)> [width]
"""
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np
import rasterio
import rasterio.features
from PIL import Image
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject

D, BATHY, PAL, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])
WIDTH = int(sys.argv[5]) if len(sys.argv) > 5 else 2400
OUT.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location("superior_palette", PAL / "superior_palette.py")
pal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pal)

W, S, E, N = -93.25, 45.70, -83.15, 50.80
COS = np.cos(np.radians(48.2))
H = int(round(WIDTH * (N - S) / ((E - W) * COS)))
# a plain lon/lat grid with non-square pixels gives exactly x proportional to lon, y to lat
tr = Affine((E - W) / WIDTH, 0, W, 0, -(N - S) / H, N)
LAKE_LEVEL = 183.2


def warp(src_path, nodata=None):
    out = np.full((H, WIDTH), np.nan, "float32")
    with rasterio.open(src_path) as src:
        reproject(rasterio.band(src, 1), out, src_transform=src.transform, src_crs=src.crs, dst_transform=tr,
                  dst_crs="EPSG:4326", resampling=Resampling.average, src_nodata=nodata if nodata is not None else src.nodata,
                  dst_nodata=np.nan)
    return out


land = warp(D / "derived" / "dem_glo90.tif") - LAKE_LEVEL
bathy = warp(BATHY, nodata=-9999.0)
import geopandas as gpd  # noqa: E402
lake_poly = gpd.read_file(D / "derived" / "superior_basin.gpkg", layer="lake").geometry.iloc[0]
basin = gpd.read_file(D / "derived" / "superior_basin.gpkg", layer="basin").geometry.iloc[0]
lake_grid = rasterio.features.rasterize([(lake_poly, 1)], out_shape=(H, WIDTH), transform=tr, fill=0, dtype="uint8").astype(bool)
# the shore from the 3" bathymetry (finer than the 1.5 km GLSEA grid); the GLSEA polygon only fills bathymetry gaps
from scipy import ndimage  # noqa: E402
lake_m = (np.isfinite(bathy) & (bathy < 0)) | (lake_grid & ~np.isfinite(bathy))
lake_m = ndimage.binary_opening(lake_m, iterations=1)
# Superior only: the bathymetry grid also reaches into Lake Michigan and the North Channel of Lake Huron
lab, _ = ndimage.label(lake_m)
keep = np.unique(lab[lake_grid & lake_m]); keep = keep[keep > 0]
lake_m = np.isin(lab, keep)
# and the lake ends at its outlet: the St. Marys below the Soo locks (east of 84.36 W, south of 46.50 N) is river
yy, xx = np.mgrid[0:H, 0:WIDTH]
below_outlet = (W + (xx + 0.5) * (E - W) / WIDTH > -84.36) & (N - (yy + 0.5) * (N - S) / H < 46.50)
lake_m &= ~below_outlet
# other water (Michigan-Huron sits about 7 m below Superior; the rest of the bathymetry grid): one flat ghost tone, no relief
south = (N - (np.arange(H)[:, None] + 0.5) * (N - S) / H) < 46.6          # Michigan-Huron only: the far north has low land too
other_m = ~lake_m & ((np.isfinite(bathy) & (bathy < 0)) | ((np.nan_to_num(land, nan=0) < -3) & south))
other_m = ndimage.binary_opening(other_m, iterations=1)
basin_m = rasterio.features.rasterize([(basin, 1)], out_shape=(H, WIDTH), transform=tr, fill=0, dtype="uint8").astype(bool)
elev = np.where(lake_m, np.where(np.isfinite(bathy), np.minimum(bathy, -1), -5), np.nan_to_num(np.maximum(land, 0.5), nan=0.5))
elev = np.where(other_m, 0.5, elev)

# multidirectional hillshade on metres (pixel size in metres at 48.2 N)
px = (E - W) / WIDTH * 111_320 * COS
py = (N - S) / H * 110_540
VE_LAKE, VE_LAND = 1.6, 6.0
z = np.where(elev < 0, elev * VE_LAKE, elev * VE_LAND)  # vertical exaggeration: the Shield is low relief at ~300 m pixels, so land needs more; with less, the hillshade washed out
gy, gx = np.gradient(z, py, px)
slope = np.arctan(np.hypot(gx, gy))
aspect = np.arctan2(-gx, gy)
shade = np.zeros_like(z)
for az, wgt in ((315, 0.5), (270, 0.2), (360, 0.2), (225, 0.1)):
    a, alt = np.radians(az), np.radians(40)
    shade += wgt * np.clip(np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(a - aspect), 0, 1)
shade = shade / shade.max()

rgb = pal.colours(elev, "C")
flat = shade[np.abs(z) < 1].mean() if (np.abs(z) < 1).any() else np.median(shade)
rel = np.clip(shade / flat, 0, 1.6)                          # 1 on flat ground, below in shadow, above facing the light
slate = pal.hex_rgb("#aeb7bf")                               # the piece's land: one light slate, relief carried by the shade
rgb_land = np.clip((0.3 * rgb + 0.7 * slate) * (0.42 + 0.58 * rel)[..., None], 0, 1)
rgb_lake = pal.shade_mix(rgb, shade, "C")
rgb = np.where(lake_m[..., None], rgb_lake, rgb_land)
ghost = pal.hex_rgb("#d9dcdd")
rgb = np.where((~basin_m & ~lake_m)[..., None], 0.55 * rgb + 0.45 * ghost, rgb)
water_ghost = pal.hex_rgb("#cbd1d4")                         # other lakes: a flat ghost, a shade darker than ghost land (no new hue)
rgb = np.where(other_m[..., None], water_ghost, rgb)
# for the Blender render (12_relief_blender.py, S3): the exaggerated heights and the unshaded colours, same grid
import os  # noqa: E402
if os.environ.get("DAY28_EXPORT"):
    alb_land = np.clip(0.3 * pal.colours(elev, "C") + 0.7 * slate, 0, 1)
    alb = np.where(lake_m[..., None], pal.colours(elev, "C"), alb_land)
    alb = np.where((~basin_m & ~lake_m)[..., None], 0.55 * alb + 0.45 * ghost, alb)
    alb = np.where(other_m[..., None], water_ghost, alb)
    np.savez_compressed(os.environ["DAY28_EXPORT"], z=z.astype("float32"), albedo=(alb * 255).astype("u1"), lake=lake_m, basin=basin_m,
                        px=px, py=py, flat_rel=np.float32(flat))
    Image.fromarray((np.clip(alb, 0, 1) * 255).astype("u1")).save(os.environ["DAY28_EXPORT"].replace(".npz", "_albedo.png"))
    print("exported", os.environ["DAY28_EXPORT"])
img = Image.fromarray((np.clip(rgb, 0, 1) * 255).astype("u1"))
img.save(OUT / "relief.webp", quality=88, method=6)
img.resize((WIDTH // 2, H // 2), Image.LANCZOS).save(OUT / "relief_half.webp", quality=86, method=6)
Image.fromarray((basin_m * 1 + lake_m * 2).astype("u1") * 100).save(OUT / "mask_check.png")
json.dump(dict(W=W, S=S, E=E, N=N, cos=float(COS), width=WIDTH, height=H, lake_level_m=LAKE_LEVEL,
               vertical_exaggeration=dict(lake=VE_LAKE, land=VE_LAND)), open(OUT / "relief.json", "w"))
print(f"relief {WIDTH} x {H}; webp {(OUT/'relief.webp').stat().st_size/1e6:.2f} MB, half {(OUT/'relief_half.webp').stat().st_size/1e6:.2f} MB")
