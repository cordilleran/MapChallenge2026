# Day 27 · New tool: Rivers rising

*Regional scale of 2021 Pacific Northwest Atmospheric River Events.* 433 river gauges in British Columbia (HYDAT) and Washington (USGS NWIS), November 1 to December 7, 2021, day by day, on a hydrological base map with hillshade. React draws the page; D3 does the geography. The page is `site/day-27.qmd`, with the map in `site/day27/`.

This README is the source for the day page: its How to read, Methods, Checks, Limitations and Sources folds carry the same text, trimmed.

## Build, in order

Set these first:

- `HYDAT_SQLITE`: path to `Hydat.sqlite3`, the Water Survey of Canada's national database.
- `GRID2021`: a folder for the 2021 daily pull (step 1).
- `RAW`: a folder for the longer gauge records (step 2).
- `BASE_RAW`: the base-map downloads, unzipped:
  - ETOPO 2022 15″ surface tiles N60W135 and N60W120;
  - HydroRIVERS v1.0 North America; HydroLAKES v1.0 polygons;
  - OpenStreetMap simplified land polygons (`simplified-land-polygons-complete-3857`, osmdata.openstreetmap.de);
  - Natural Earth 10 m: country and state boundary lines, populated places, urban areas;
  - three GeoNames extracts made from `allCountries.txt` (step 4a).
- `HYBAS`: `hybas_na_lev06_v1c.zip` (HydroBASINS v1c, level 6).

Python: the gauge steps need only the standard library. The base map needs `requirements.txt` (NumPy, rasterio, Pillow, SciPy, pyproj) and the GDAL tools `ogr2ogr`, `gdalwarp` and `gdalbuildvrt`. Node 22 builds the page.

```bash
# 1. 2021 daily flows and station tables for the region (a few minutes)
python3 -I scripts/pull_gauges_2021.py "$GRID2021"
# 2. 1991-2020 daily flows, the WA site table, WA 15-minute flows and the 2021 BC peaks (about 30 minutes;
#    rerun-safe: a finished file is kept, an interrupted one is left as .part and fetched again)
python3 -I scripts/pull_baselines.py "$GRID2021" "$RAW"
# 3. The gauge file: rises, flow against 1991-2020, hourly WA series
python3 -I scripts/build_gauges.py "$GRID2021" "$RAW" app/public/data/gauges.json
cd app && npm install
# 4a. GeoNames summits, streams and lakes in the map's box (columns: id, name, lat, lon, code, country, ...)
box='($9=="CA"||$9=="US") && $6>=-131.5 && $6<=-111.5 && $5>=45.05 && $5<=54'
awk -F'\t' -v OFS='\t' "$box"' && $7=="T" && ($8=="PK"||$8=="MT") {print $1,$2,$5,$6,$8,$9,$11,$16,$17}' allCountries.txt > "$BASE_RAW/geonames_peaks.tsv"
awk -F'\t' -v OFS='\t' "$box"' && $7=="H" && $8=="STM" {print $1,$2,$5,$6,$8,$9}' allCountries.txt > "$BASE_RAW/geonames_streams.tsv"
awk -F'\t' -v OFS='\t' "$box"' && $7=="H" && ($8=="LK"||$8=="RSV") {print $1,$2,$5,$6,$8,$9}' allCountries.txt > "$BASE_RAW/geonames_lakes.tsv"
# 4b. Base map (about 3 minutes; reads public/data/gauges.json to name the basins), and the locator's world outline
python -I scripts/build_basemap.py "$BASE_RAW" "$HYBAS" public/data/base
npm run world-land
# 5. River pulse, the fine reach tiles and the gauged rivers' labels (after 3 and 4)
python -I scripts/build_pulse.py .build/reaches.json public/data/gauges.json public/data/base
# 6. Page, into the site
npm run build && rsync -a --delete dist/ ../../site/day27/
```

`npm run dev` serves the app alone. The build uses a relative base, so `dist/` works in any folder. The scripts write `app/public/data/`, which git ignores; the published copy of the same files is `site/day27/data/` (or copy it back to run the app without rebuilding the data).

## How to read

- **Rising** (the default). An amber dot is a gauge whose flow that day is at least 1.5 times the median of the 7 days before. Bigger and darker dots are bigger rises: pale 1.5 to 3 times, mid 3 to 8, dark 8 or more. A grey dot with an amber ring is already at its 95th percentile for the week but not rising: it was high before the week began.
- **Against normal.** The dots take the day's percentile among 1991–2020 flows for the same week of the year. Dark amber is the 95th percentile and up; an outlined dark dot is above the 1991–2020 maximum. Percentiles, not ratios, because a big river at twice its normal is rarer than a creek at six times.
- **River widths.** With "Flow that day", a reach near a gauge swells and thins with that gauge's flow; fainter reaches have no gauge near enough and keep their mean-flow width. Creeks draining 10 to 300 km² appear from 3× zoom.
- **Gauge card.** Point at a gauge, or search for it ("Find a gauge": river, place or id). The card shows its five weeks of daily flow against its normal (dashed), rises in amber, hourly flow for Washington gauges and the instantaneous peak for BC gauges. The chosen gauge is ringed and named on the map.
- **Strips.** One bar per day. Top: gauges rising, stacked by size of rise. Bottom: every gauge with a normal, as shares by percentile; the dark line is the median gauge's flow as a multiple of its normal. Click a bar to go to that day.
- **Watersheds.** Point at a sub-basin for its name, size and heights, with the larger basin it sits in outlined. The four grey tones only tell neighbouring basins apart.
- **Full-screen dashboard** (`?view=full`): the map fills the screen; the strips, a key and the card sit over it, with the compass and scale bar at the top. It takes every gesture. On the page, a plain wheel or one finger scrolls.
- **Keys:** with the map focused, left and right arrows step the day and Space plays.
- **Links carry state:** `?base=&day=&mode=normal&flow=mean&theme=dark&gauge=BC-08MF068&at=lon,lat,zoom&view=full`. `day` counts from November 1, so 31 is December 1.

## Methods

1. **Gauges.** Daily mean flow at 210 BC gauges (HYDAT) and 223 Washington gauges (USGS NWIS) with data between November 1 and December 7, 2021. Seven constructed channels (canals, a flume and diversion channels) are left out.
2. **Rising.** A gauge rises on a day its flow is at least 1.5 times the median of the seven days before (at least five of them present), with the flow and the median both above zero. This is the rule of the author's Grid-2021 sonification, Figure 4.1. Dot area runs on a log scale from 1.5 to 25 times.
3. **Against normal.** The day's flow as a percentile of all 1991–2020 daily flows within three days of the same calendar day, at gauges with ten or more years in that window. Seven BC gauges with short 1991–2020 records use their full record. 390 gauges have a normal.
4. **Rivers.** HydroRIVERS reaches draining 10 km² or more, simplified, smoothed (two rounds of Chaikin corner cutting, reach ends fixed) and thinned to about 30 m. A gauge sits on the reach within 2 km whose drainage area is within a factor of two of its own (361 gauges). From there its signal runs up and down the network while the reach's drainage area stays within a factor of three, never through a lake or reservoir of 1 km² or more (HydroLAKES). A reach takes the gauge closest to it in drainage area. Its width is its mean-flow width times the square root of the gauge's flow over the gauge's own mean flow. Reaches of 10 to 300 km² ship in 1° tiles (`public/data/base/fine/`). The donor rules are in `app/scripts/build_pulse.py`.
5. **Sub-daily.** For Washington, hourly means of the USGS 15-minute record (212 gauges). For BC, HYDAT keeps only the year's instantaneous peak; where it fell in the window (66 gauges) the card marks it with its time.
6. **Base map.**
   - Relief: ETOPO 2022 at 15″, warped to 400 m on the same sphere as the map's projection (Lambert conformal conic, 46° and 52° N), shaded from four directions and split into shadow and highlight layers. The land tint is cut to the OpenStreetMap coast.
   - Lakes and reservoirs: HydroLAKES, 1 km² and up, named from HydroLAKES or the GeoNames lake inside them (HydroLAKES drops "Lake" from many Canadian names).
   - Built-up areas: Natural Earth 10 m urban areas.
   - Peaks: GeoNames summits with a height, shown by isolation, the distance to the nearest higher named summit: 80 km or more at every zoom, 40 km from 2×, 20 km from 3×, 10 km from 4.5×. Names ending in Range, Ridge, Plateau and the like are left out.
   - Watersheds: HydroBASINS level 6, in four tones by level 4 basin (greedy colouring, so neighbours differ). A sub-basin is named by the lowest gauge inside it; else by a gauge on its main river (within 1.5 km, draining within a factor of three); else by the GeoNames stream within 1 km of its outlet; else by its largest lake. Heights are the relief's minimum, maximum and mean over its land.
7. **Labels.** Each river name sits on the straightest stretch of its line long enough to hold it: the window whose points stray least from the chord between its ends, preferring level stretches, refused if it bends more than 6% of its length. Rivers with a gauge are labelled from the gauge's reach, 30 km up and down the river; 14 large rivers are placed by hand. Labels go down in one pass, most important first (flood towns, cities, hand-placed rivers, lakes by size, gauged rivers, peaks), and none overlaps another.

## Checks

- November 15: 287 gauges rising. Figure 4.1 counted 290: one was a dry canal (zero flow, which the rule counted as a rise every day) and two were diversion channels. The only other change across the shared gauges is four dry days at Clover Creek.
- Fraser at Hope on December 1: 1.94 times its normal and at its 98th percentile; Quinsam River on November 15: 6.1 times normal but only at its 88th. Ratios mislead across river sizes, so the map colours by percentile.
- The gauged 1991–2020 mean divided by HydroRIVERS' modelled mean flow, at the 361 gauge reaches: median 1.12 (middle 80%: 0.47 to 1.95), range 0.05 to 8.2. Dividing each gauge's flow by its own mean takes that error out of the pulse.
- Projection: D3's conic against PROJ for the relief warp, three points, within 0.1 m (a one-off check).
- Names: the 25 largest lake names and a sample of 19 basin names read through by hand.
- Drawing speed in Firefox, scripted pan: 50 ms a frame before the canvas rebuild, 17 ms after; day slider 67 to 17 ms (one-off measurements in headless Firefox, before the finer layers were added).

## Limitations

- Daily means flatten peaks. At the 66 BC gauges with a peak in the window, the instantaneous peak was a median 1.4 times the daily mean (up to 2.8); at Washington gauges the hourly maximum on the peak day was a median 1.2 times.
- Every gauge counts once, so small creeks outweigh large rivers in the shares.
- 118 gauges are on regulated rivers: HYDAT's flag in BC, and in Washington a list of 40 gauges below dams or diversions, made by hand. Their flow is what the dams released.
- The river pulse is an estimate: one gauge's flow ratio spread along its river, without routing or travel time. 78% of reaches draining 300 km² or more, and 98% of the smaller ones, have no gauge close enough in size and stay at their mean width.
- HydroRIVERS lines come from a 15″ grid (about 400 m); smoothing makes them read as rivers, but they are not surveyed channels. The finer BC Freshwater Atlas and US National Hydrography Dataset do not join at the border.
- Basin names come from the nearest gauge, stream or lake, not from an official naming; the card says which.
- The window ends on December 7, while a third of BC gauges were still at their 95th percentile or above.
- The 1991–2020 baseline at Elwha River spans the removal of its two dams (2011–2014).
- Past three times zoom, the 400 m relief turns soft.

## Drawing

Three canvases and one SVG layer:

- The relief, the rivers and the lakes move by a CSS transform during a gesture and are redrawn sharp when it stops. Lakes are drawn over the rivers.
- The gauges are redrawn every frame, with the chosen gauge's ring and name and the outline of a basin under the pointer.
- The labels and furniture are SVG.

In Firefox an earlier all-SVG version took 50 ms a frame to pan; the canvas version takes 17 ms. A canvas prototype, timed one layer at a time, showed the cost was Firefox repainting the large SVG images and paths.

## Sources and licences

| Layer | Source | Licence |
|---|---|---|
| Flows | HYDAT (Water Survey of Canada, release of 2026-07-17); USGS NWIS daily and instantaneous values | OGL-Canada; US public domain |
| Rivers, basins | HydroRIVERS v1.0, HydroBASINS v1c (Lehner and Grill 2013) | HydroSHEDS licence: free with attribution |
| Lakes | HydroLAKES v1.0 (Messager et al. 2016) | CC BY 4.0 |
| Relief | ETOPO 2022 15″, NOAA NCEI, doi:10.25921/fd45-gt74 | Public domain |
| Coast | OpenStreetMap land polygons, simplified (osmdata.openstreetmap.de), © OpenStreetMap contributors | ODbL 1.0 |
| Names of peaks, streams, lakes | GeoNames | CC BY 4.0 |
| Borders, places, built-up areas | Natural Earth 10 m; 110 m land through world-atlas 2.0.2 | Public domain; world-atlas ISC |
| Fonts | Newsreader, IBM Plex Mono | OFL |
| Libraries in the page | React, D3, Base UI, lucide, topojson-client, class-variance-authority, cn | MIT or ISC (see `THIRD_PARTY.md`) |

`gauges.json` holds daily means, ratios and percentiles computed by the author from HYDAT and NWIS. It is not an official Water Survey of Canada or USGS product. Contains information licensed under the Open Government Licence – Canada. `land.json` is a derived extract of OpenStreetMap data and stays under the ODbL.

Entered by hand: six towns, six summits, the river-label start points, the seven excluded constructed channels, the 40 Washington gauges below dams or diversions (`scripts/build_gauges.py`), and one lake name ("Arrow Lakes", `app/scripts/build_basemap.py`).

## How it was made

I chose the theme, the event and the changes. Claude Code (Anthropic; Claude Opus 5.5) built the data pipeline and the page and tested it in headless Chromium and Firefox. Gemini 4 Neon (Google, through Antigravity) reviewed the plan and prototyped the canvas map. A Claude Sonnet subagent and Gemini 4 Hydrogen reviewed the code before publication.
