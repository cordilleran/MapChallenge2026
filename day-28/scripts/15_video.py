"""Day 28 (after publication), the video for YouTube and Substack: the live page, a mouse drag east to west on 6 March
2026 (the "Listen first" walk reversed), recorded from the page's own tab, so picture and sound share one stream and stay in sync.

Needs a PulseAudio null sink named d28rec (pactl load-module module-null-sink sink_name=d28rec) so the page is not heard
on the speakers; Playwright mutes Chromium unless --mute-audio is dropped. Writes a raw WebM. Finish with ffmpeg: two-pass
loudnorm to -16 LUFS, H.264 CRF 14, AAC 320k, 30 fps, a 0.6 s fade in and 1.5 s fade out.

Usage: python 15_video.py OUT.webm
"""
import base64, os, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
CH = Path.home()/".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"
OUT = Path(sys.argv[1]); W_, S_, E_, N_ = -93.25, 45.70, -83.15, 50.80
PTS = [[-84.9, 46.75, 0], [-86.2, 47.4, 5], [-88.0, 47.7, 10], [-90.0, 47.4, 15], [-91.9, 46.85, 20]]   # the "Listen first" walk, reversed
CSS = """main { max-width: 1250px; } .hud { zoom: 1.5; } .top h1 { font-size: 40px; margin: 6px 0 0; } .top .deck { font-size: 21px; margin: 0 0 8px; } .railbox, .railbox output { font-size: 19px; } .mapwrap { max-height: none; } #hint, .zoom, #status, #readout, #play, #sound, #start,
 .controls button, details, section, .steps, .walks { display: none !important; } .top h1 { margin-top: 4px; }"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=str(CH), ignore_default_args=["--mute-audio"], env={**os.environ, "PULSE_SINK": "d28rec"},
        args=["--autoplay-policy=no-user-gesture-required", "--auto-accept-this-tab-capture"])
    pg = b.new_page(viewport={"width": 1920, "height": 1080})   # tab capture records CSS pixels, so the page is 1920 wide and the words are enlarged by CSS
    pg.goto("https://cordilleran.github.io/MapChallenge2026/day28/index.html?day=2026-03-06")
    pg.wait_for_function("document.getElementById('status').textContent === ''", timeout=60000)
    pg.add_style_tag(content=CSS); pg.wait_for_timeout(1500)
    bx = pg.locator("#map").bounding_box()
    xy = lambda lon, lat: (bx["x"] + (lon - W_) / (E_ - W_) * bx["width"], bx["y"] + (N_ - lat) / (N_ - S_) * bx["height"])
    pg.mouse.click(5, 1075)   # a user gesture for the capture
    pg.evaluate("""async () => {
      const s = await navigator.mediaDevices.getDisplayMedia({video: {frameRate: 30, width: {ideal: 1920, max: 1920}, height: {ideal: 1080, max: 1080}}, audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}, preferCurrentTab: true});
      window.__settings = s.getVideoTracks()[0].getSettings();
      window.__rec = new MediaRecorder(s, {mimeType: "video/webm;codecs=vp9,opus", videoBitsPerSecond: 24e6, audioBitsPerSecond: 320000});
      window.__chunks = []; __rec.ondataavailable = (e) => __chunks.push(e.data); __rec.start(500);
    }""")
    pg.wait_for_timeout(1200)                      # the still, before the touch
    pg.mouse.move(*xy(*PTS[0][:2])); pg.mouse.down(); pg.wait_for_timeout(1200)   # sound starts on the first touch, at the east end
    t0 = time.perf_counter(); T = PTS[-1][2]
    while (t := time.perf_counter() - t0) < T:
        k = next(i for i in range(len(PTS) - 1) if PTS[i + 1][2] >= t)
        a, c = PTS[k], PTS[k + 1]; f = (t - a[2]) / (c[2] - a[2]); f = f * f * (3 - 2 * f) if k in (0, len(PTS) - 2) else f
        pg.mouse.move(*xy(a[0] + (c[0] - a[0]) * f, a[1] + (c[1] - a[1]) * f)); time.sleep(1 / 60)
    pg.mouse.move(*xy(*PTS[-1][:2])); pg.wait_for_timeout(1500); pg.mouse.up(); pg.wait_for_timeout(2500)   # the lift, and its fade
    b64 = pg.evaluate("""async () => { __rec.stop(); await new Promise((r) => (__rec.onstop = r));
      const buf = new Uint8Array(await new Blob(__chunks).arrayBuffer()); let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(bin); }""")
    print(pg.evaluate("window.__settings")); OUT.write_bytes(base64.b64decode(b64)); b.close()
print("wrote", OUT, OUT.stat().st_size)
