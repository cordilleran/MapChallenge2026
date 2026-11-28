"""Day 28 UI test: drives the page in Chromium (the Edge engine) and Firefox with Playwright.

Checks: no console errors; a touch drag across the lake leaves the HUD filled and the wake drawn; the long press keeps
a bookmark; play advances the day; the mixer builds six levels; full screen fills the window and comes back. Writes screenshots (desktop and phone) to OUT.

Usage: python ui_test.py <base url, e.g. http://127.0.0.1:8899/day28/> <out dir> [chromium|firefox ...]
Browsers come from ~/.cache/ms-playwright (CHROME, FIREFOX below).
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE, OUT = sys.argv[1], Path(sys.argv[2])
WHICH = sys.argv[3:] or ["chromium", "firefox"]
CACHE = Path.home() / ".cache/ms-playwright"
CHROME = Path(os.environ.get("PW_CHROMIUM", CACHE / "chromium-1255/chrome-linux64/chrome"))   # else Playwright's own browser
FIREFOX = Path(os.environ.get("PW_FIREFOX", CACHE / "firefox-1572/firefox/firefox"))
OUT.mkdir(parents=True, exist_ok=True)


def run(p, name):
    btype = p.chromium if name == "chromium" else p.firefox
    exe = CHROME if name == "chromium" else FIREFOX
    args = ["--autoplay-policy=no-user-gesture-required"] if name == "chromium" else []
    br = btype.launch(executable_path=str(exe) if exe.exists() else None, args=args,
                      firefox_user_prefs={"media.autoplay.default": 0} if name == "firefox" else None)
    res = {"browser": name}
    for label, ctx_args in (("desk", dict(viewport={"width": 1280, "height": 1000})),
                            ("phone", dict(viewport={"width": 412, "height": 900}, device_scale_factor=2, is_mobile=name == "chromium", has_touch=True))):
        ctx = br.new_context(**ctx_args)
        page = ctx.new_page()
        errs = []
        page.on("console", lambda m, errs=errs: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e, errs=errs: errs.append(str(e)))
        page.goto(BASE + "index.html", wait_until="load")
        page.wait_for_function("document.getElementById('status').textContent === ''", timeout=30000)
        box = page.locator("#map").bounding_box()
        # a drag across the lake, west to east, by pointer events (mouse on the desk, touch-type pointer on the phone)
        x0, y0 = box["x"] + box["width"] * 0.25, box["y"] + box["height"] * 0.75
        x1, y1 = box["x"] + box["width"] * 0.7, box["y"] + box["height"] * 0.6
        page.mouse.move(x0, y0)
        page.mouse.down()
        for k in range(1, 25):
            page.mouse.move(x0 + (x1 - x0) * k / 24, y0 + (y1 - y0) * k / 24)
            page.wait_for_timeout(30)
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT / f"{name}_{label}_drag.png"))
        page.mouse.up()
        r = {"hud": page.locator("#hud").inner_text(), "hud_visible": page.locator("#hud").is_visible()}
        page.wait_for_timeout(900)
        r["readout"] = page.locator("#readout").inner_text()
        page.keyboard.press("Tab")
        page.locator("#map").focus()
        page.keyboard.press("b")
        r["bookmarks"] = page.locator("#bookmarks li").count()
        d0 = page.locator("#rail").input_value()
        page.locator("#play").click()
        page.wait_for_timeout(3600)
        r["play_from_to"] = [d0, page.locator("#rail").input_value()]
        page.locator("#play").click()
        page.locator(".mixer summary").click()
        r["levels"] = page.locator(".lv").count()
        # full screen: the map fills the window, the panel is there, and the button brings the page back
        page.locator("#fs").click(); page.wait_for_timeout(500)
        mb = page.locator("#map").bounding_box(); vw, vh = page.evaluate("[innerWidth, innerHeight]")   # real full screen can resize the window
        r["fullscreen"] = [round(mb["width"]) == vw and round(mb["height"]) == vh, page.locator("#panel-toggle").is_visible()]
        page.locator("#fs").click(); page.wait_for_timeout(300)
        r["fullscreen"].append(not page.evaluate("document.body.classList.contains('fs')"))
        page.screenshot(path=str(OUT / f"{name}_{label}_full.png"), full_page=True)
        r["errors"] = errs
        res[label] = r
        ctx.close()
    br.close()
    return res


with sync_playwright() as p:
    out = [run(p, b) for b in WHICH]
(OUT / "ui_result.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))
print(json.dumps(out, indent=1, ensure_ascii=False))
