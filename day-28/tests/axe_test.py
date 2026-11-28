"""Day 28 accessibility check: axe-core (WCAG 2.1 A and AA) on the map page, with its folds open and a place
played, and on the wrapper page. Usage: python axe_test.py <base url of the site> <axe.min.js> [out.json]"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE, AXE = sys.argv[1], Path(sys.argv[2]).read_text()
CHROME = Path(os.environ.get("PW_CHROMIUM", Path.home() / ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"))
res = {}
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=str(CHROME) if CHROME.exists() else None, args=["--autoplay-policy=no-user-gesture-required"])
    for name, url, prep in (("map", "day28/index.html", True), ("map_phone", "day28/index.html", True), ("wrapper", "day-28.html", False)):
        page = br.new_page(viewport={"width": 412, "height": 900} if "phone" in name else {"width": 1280, "height": 1000})
        page.goto(BASE + url, wait_until="load")
        if prep:
            page.wait_for_function("document.getElementById('status').textContent === ''", timeout=30000)
            page.evaluate("document.querySelectorAll('details.fold').forEach((d) => (d.open = true))")   # every fold open
            page.locator("#places .place").first.click()
            page.locator("#bm-add").click()
            page.wait_for_timeout(500)
        page.add_script_tag(content=AXE)
        r = page.evaluate("axe.run(document, {runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa']}})")
        res[name] = [{"id": v["id"], "impact": v["impact"], "help": v["help"], "nodes": [n["target"] for n in v["nodes"]][:6]} for v in r["violations"]]
        page.close()
    br.close()
print(json.dumps(res, indent=1))
if len(sys.argv) > 3:
    Path(sys.argv[3]).write_text(json.dumps(res, indent=1))
