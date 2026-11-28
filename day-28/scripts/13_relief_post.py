"""Day 28, S3: finish the Blender relief for the page.

The render's light is turned into a relative shade (render over the unshaded colours, 1 on flat ground) and laid on
the colours the same way the stand-in did (10_relief.py: land 0.42 + 0.58 x shade on a slate base), so the Blender
light (cast shadows, sky fill) replaces the numpy hillshade and the page keeps its palette and contrast.
The lake takes the render's own shading, scaled so its median matches the stand-in's.

Usage: python3 -I 13_relief_post.py HEIGHTS.npz RENDER.png STANDIN_relief.webp OUT_DIR [GAIN] [MIX]   (writes relief.webp, relief_half.webp, lake_mask.png)
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

NPZ, REN, STAND, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])
d = np.load(NPZ)
alb = d["albedo"].astype("f4") / 255
lake, basin, z = d["lake"], d["basin"], d["z"]
ren = np.asarray(Image.open(REN).convert("RGB")).astype("f4") / 255   # 8-bit copy of the 16-bit render (ffmpeg)
stand = np.asarray(Image.open(STAND).convert("RGB")).astype("f4") / 255


def lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


lum = lambda c: (0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2])  # noqa: E731
shade = lum(lin(ren)) / np.maximum(lum(lin(alb)), 1e-4)
flat = ~lake & (np.abs(z) < 30) & basin
GAIN = float(sys.argv[5]) if len(sys.argv) > 5 else 1.6   # contrast of the light around flat ground (the Shield is low relief)
rel = np.clip(1 + GAIN * (shade / np.median(shade[flat]) - 1), 0, 1.12)   # highlights capped: bright land would read as the snow drawn over it
# MIX: share of the Blender light; the rest is the stand-in's multidirectional hillshade, recovered from its picture
MIX = float(sys.argv[6]) if len(sys.argv) > 6 else 1.0
fac_stand = lum(stand) / np.maximum(lum(alb), 1e-4)        # the stand-in multiplied its colours by this (sRGB)
fac = MIX * (0.42 + 0.58 * rel) + (1 - MIX) * fac_stand
land = np.clip(alb * fac[..., None], 0, 1)
k = np.median(lum(stand)[lake]) / np.median(lum(ren)[lake])
lakec = np.clip(ren * k, 0, 1)
out = np.where(lake[..., None], lakec, land)
img = Image.fromarray((out * 255 + 0.5).astype("u1"))
OUT.mkdir(parents=True, exist_ok=True)
img.save(OUT / "relief.webp", quality=88, method=6)
img.resize((img.width // 2, img.height // 2), Image.LANCZOS).save(OUT / "relief_half.webp", quality=86, method=6)
# the fine shoreline (NCEI 3", as the relief) as an alpha mask: the page clips the day's ice to it
m = np.zeros(lake.shape + (4,), "u1"); m[..., 3] = lake * 255
Image.fromarray(m, "RGBA").save(OUT / "lake_mask.png", optimize=True)
print(f"flat shade median {np.median(shade[flat]):.3f}; lake gain {k:.3f}; land lum {lum(land)[~lake].mean():.3f} (stand-in {lum(stand)[~lake].mean():.3f})")
