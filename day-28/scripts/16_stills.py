"""Day 28 stills: 2x PNGs of the live page (3840 x 2160), written to ./stills/ (make it first). Usage: python 16_stills.py"""
from pathlib import Path
from playwright.sync_api import sync_playwright
CH = Path.home()/".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"
W_, S_, E_, N_ = -93.25, 45.70, -83.15, 50.80
CSS = """main { max-width: 1250px; } .mapwrap { max-height: none; } .hud { zoom: 1.5; } .top h1 { font-size: 40px; margin: 6px 0 0; }
 .top .deck { font-size: 21px; margin: 0 0 8px; } .railbox, .railbox output { font-size: 19px; }
 #hint, .zoom, #status, #readout, #play, #sound, .controls button, details, section, .steps, .walks { display: none !important; }"""
SHOTS = [("01-central-basin-6march", "2026-03-06", (-87.55, 47.25)), ("02-central-basin-2april", "2026-04-02", (-87.55, 47.25)),
         ("03-whitefish-bay-6march", "2026-03-06", (-84.85, 46.7)), ("04-western-arm-6march", "2026-03-06", (-91.2, 47.0)),
         ("05-st-louis-river-2april", "2026-04-02", (-92.35, 46.68))]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=str(CH), args=["--autoplay-policy=no-user-gesture-required"])
    for name, day, (lon, lat) in SHOTS:
        pg = b.new_page(viewport={"width": 1920, "height": 1080}, device_scale_factor=2)
        pg.goto(f"https://cordilleran.github.io/MapChallenge2026/day28/index.html?day={day}")
        pg.wait_for_function("document.getElementById('status').textContent === ''", timeout=60000)
        pg.add_style_tag(content=CSS); pg.wait_for_timeout(1200)
        bx = pg.locator("#map").bounding_box()
        pg.mouse.click(bx["x"] + (lon - W_) / (E_ - W_) * bx["width"], bx["y"] + (N_ - lat) / (N_ - S_) * bx["height"])
        pg.wait_for_timeout(1500); pg.mouse.move(5, 5); pg.wait_for_timeout(300)
        pg.screenshot(path=f"stills/{name}.png"); print(name, pg.locator("#hud .hplace b").inner_text()); pg.close()
    # the place cards, opened
    pg = b.new_page(viewport={"width": 1280, "height": 1000}, device_scale_factor=2)
    pg.goto("https://cordilleran.github.io/MapChallenge2026/day28/index.html?day=2026-03-06")
    pg.wait_for_function("document.getElementById('status').textContent === ''", timeout=60000)
    pg.evaluate("document.getElementById('places-fold').open = true"); pg.wait_for_timeout(600)
    pg.locator("#places").screenshot(path="stills/06-place-cards-6march.png"); b.close()
