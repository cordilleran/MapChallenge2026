"""Day 28: the calendar thumbnail and the social card, from the page itself (2 April, no cursor).

Usage: python 14_thumb.py <base url of site/> <site dir>   (Playwright; Chromium from ~/.cache/ms-playwright)
Writes site/img/day28_thumb.webp and site/img/og/day28.png (600 x 480, like the other days).
"""
import io
import os
import sys
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

BASE, SITE = sys.argv[1], Path(sys.argv[2])
CHROME = Path(os.environ.get("PW_CHROMIUM", Path.home() / ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"))
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=str(CHROME) if CHROME.exists() else None)
    page = br.new_page(viewport={"width": 1400, "height": 1200}, device_scale_factor=2)
    page.goto(BASE + "day28/index.html?day=2026-04-02", wait_until="load")
    page.wait_for_function("document.getElementById('status').textContent === ''", timeout=30000)
    page.wait_for_timeout(800)
    png = page.locator("#map").screenshot()
    br.close()
im = Image.open(io.BytesIO(png)).convert("RGB")
w, h = im.size
# the lake and its north shore: a 5:4 window over the middle of the basin
cw = int(w * 0.80); ch = int(cw * 4 / 5)
x0 = int(w * 0.10); y0 = min(h - ch, int(h * 0.26))
crop = im.crop((x0, y0, x0 + cw, y0 + ch)).resize((600, 480), Image.LANCZOS)
crop.save(SITE / "img" / "day28_thumb.webp", quality=84, method=6)
crop.save(SITE / "img" / "og" / "day28.png", optimize=True)
print("thumb", crop.size, "from", im.size)
