# Day 28 · Senses: Feeling: Superior Feeling

*The 2026 breakup, under the finger.* A touch map of the Lake Superior basin from 1 March to 4 April 2026. Move a finger, a mouse or the arrow keys over the land and the lake and hear what is under it: a deep-water drone everywhere, open water or ice and how fast it is breaking, the snowpack and the rivers on the land, and the day's wind, snow and rain. The page is `site/day-28.qmd`, with the map in `site/day28/` (plain HTML, CSS and two JavaScript modules, no libraries).

The day page carries the story in words, the voice table, methods, checks, limitations and sources. This README is the build.

## What is in `site/day28/`

- `index.html`, `style.css`: the page.
- `engine.js`: the sound, in Web Audio. Four seats, so no more than four voices sound at once: the drone (bed); open-water strings, ice glass or the snowpack pad (surface); the breakup crackle or the river (motion); the wind with falling snow or rain (sky). Six levels, three falling-snow voices, two wind voices and a speaker mode.
- `app.js`: the data, the drawing, touch, keyboard, the spoken readout, the dashboard at the cursor, places, walks, playing the days, bookmarks and their tour link. `?day=2026-04-02` opens on a day, `?at=lon,lat` on a place, `#tour=` carries bookmarks, `?debug` shows the voice count and the latency, `?selftest` runs the self-test against `tests/serve_test.py`.
- `data/`: every field the page samples, as small gzip binaries (35 days, 1.6 MB; 0.6 MB to first sound) and `meta.json` (grids, scales, dates, regions, river systems and gauge series). The browser decompresses them with `DecompressionStream`.
- `img/relief.webp` (and a half-size copy): the relief, rendered once; the page draws each day's snow and ice over it. `img/lake_mask.png`: the 3-arc-second lake, which clips the ice.

## Build, in order

Set these first:

- `D`: a datastore folder outside the repo; the scripts make `raw/`, `extract/` and `derived/` inside it. Put `hybas_na_lev06_v1c.zip` (HydroBASINS level 6) and `HydroRIVERS_v10_na_shp.zip` (HydroRIVERS North America), both from [hydrosheds.org](https://www.hydrosheds.org/), in `$D/raw/`.
- `ICE`: the Superior Ice Year season files (GLSEA ice and surface temperature, `sup_ice_wy2526.nc` and its SST twin), made by `scripts/fetch_icecover.py` in [sonify-viz](https://github.com/cordilleran/sonify-viz).
- `PALETTE_DIR`: the folder holding sonify-viz's `scripts/superior_palette.py` (the piece's colours).
- `BATHY`: NOAA NCEI's Lake Superior 3-arc-second bathymetry GeoTIFF.
- `OUT`: a scratch folder for the relief's intermediate files (about 20 MB).

Python 3.12 with the packages pinned in `requirements.lock.txt`; Blender 5.3 for the relief; ffmpeg; Playwright for the tests and the thumbnail (set `PW_CHROMIUM` and `PW_FIREFOX` to browser binaries, or leave them unset to use Playwright's own). ERA5 needs a Copernicus CDS account (`~/.cdsapirc`).

```bash
python3 -I scripts/01_basin_rivers.py "$D"                 # HydroBASINS level 6 upstream of the St. Marys; HydroRIVERS in the basin
python3 -I scripts/02_lake_ice_inflows.py "$D" "$ICE"      # GLSEA ice and SST for the 35 days; inflow reaches
python3 -I scripts/03_gauges.py "$D"                       # USGS NWIS and Water Survey of Canada daily flow, 61 gauges
python3 -I scripts/04_era5_cds.py "$D"                     # ERA5-Land and ERA5 from the CDS
for f in "$D"/raw/era5land_2026*.nc "$D"/raw/era5sl_2026*.nc; do   # each download is a zip of two NetCDFs, whatever its name
  d="$D/extract/era5/$(basename "$f" .nc)"; mkdir -p "$d"; unzip -o -q "$f" -d "$d"; done
python3 -I scripts/05_dem.py "$D"                          # Copernicus GLO-90 tiles from AWS open data
python3 -I scripts/07_regions_bench.py "$D" "$ICE" "$BATHY" eleven 8   # the eleven lake regions (beta 8, D430)
python3 -I scripts/08_river_field.py "$D"                  # nearest channel, its size and river system, on a 0.01-degree grid
python3 -I scripts/09_pack.py "$D" "$ICE" ../site/day28/data "$BATHY"
python3 -I scripts/11_vectors.py "$D" ../site/day28/data   # rivers, outline, places
# the relief: heights and colours, one Blender render, then the finish
DAY28_EXPORT="$OUT/heights.npz" python3 -I scripts/10_relief.py "$D" "$BATHY" "$PALETTE_DIR" "$OUT/standin"
blender -b -P scripts/12_relief_blender.py -- "$OUT/heights.npz" "$OUT/render.png" 64 1
ffmpeg -i "$OUT/render.png" -pix_fmt rgb24 "$OUT/render8.png"
python3 -I scripts/13_relief_post.py "$OUT/heights.npz" "$OUT/render8.png" "$OUT/standin/relief.webp" ../site/day28/img 1.4 0.5
python3 scripts/14_thumb.py http://127.0.0.1:8899/ ../site   # calendar thumbnail and social card, from the served page
# after publication: the video (needs a PulseAudio null sink, see the script) and 2x stills, from the live page
python3 scripts/15_video.py "$OUT/raw.webm"
python3 scripts/16_stills.py
```

`06_greenup_appeears.py` (MODIS green-up from NASA AppEEARS) is held for a later version: on these days green-up has not happened.

## Tests

- `tests/serve_test.py` serves `site/` on 127.0.0.1 and takes the page's self-test results (`?selftest`): three lake points read straight from the grid against what the page samples, the words at seven places, the voice count, every falling-snow and wind voice, bookmarks and their link, and two days of play.
- `tests/ui_test.py` drives the page in Chromium and Firefox at desktop and phone sizes with Playwright: a drag across the lake, the dashboard, a bookmark, play, the mixer, and console errors.
- `tests/axe_test.py` runs axe-core (WCAG 2.1 A and AA) on the map, with its folds open, and on the wrapper page.

## Limits

GLSEA ice is an analysis on a 1.4 km grid; ERA5 and ERA5-Land are reanalyses (snow and wind are modelled); Canadian gauge data for 2026 are provisional; gust swells follow the day's gust over its mean wind, not observed timing; the Long Lac and Ogoki diversions are not drawn until their lines are traced from a source. The eleven lake regions are cut by through-water distance from named seeds, so their open-water divides are a design choice.

## Credits

I chose the lake, the day, the senses to map and the changes along the way. Claude Code (Anthropic; Claude Opus 5.5) built the data pipeline, the sound engine, the page and its tests. Claude Fable 5.2 and Gemini Neon (through Antigravity) reviewed the design. Data sources and licences: [`THIRD_PARTY.md`](../THIRD_PARTY.md), Day 28.
