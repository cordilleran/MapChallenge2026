# Arctic genre B-sides: two pages that show what you hear

Listening pages for the Arctic genre B-sides of *The Wheel*. Each page plays one piece and draws the same data the music is made from, week by week, 1979 to 2026. The Map Challenge copy (Day 25) holds the drum line only.

- `drumline.html`: ten drummers on the Arctic seas, on a polar map. A drummer plays while its sea holds ice and falls silent below 15 % of its own maximum. A year dial around each drummer keeps a tick for every ice year: ink for the weeks it played, grey for the weeks it sat out. Brass enters at the rim as open water passes 30 % and 55 %. The audio opens with a 28-second prelude, a roll call of the drummers at their 1979 to 1988 average ice; the page draws it as its own stretch before 1979.
- `meute.html` (not in the Day 25 copy): a brass band on a year clock. The wheel's notes turn from marimba to horn as ice volume falls, with the chord plan around the rim and a band score below.

Add `?t=` and a number of seconds (audio time, as the clock shows it) to a page's address to start there, for example `drumline.html?t=570` for September 2012.

## How it is built

- `data/*.json` holds the event score of each render (every note, with its time) and the weekly data the notes were made from. The export checks that the number of events going in equals the number coming out, and that the wheel's notes per year match the score in all 48 years.
- `assets/` holds the weekly ice-concentration frames and the polar terrain, shared with *The Wheel*.
- `common.js` holds the shared clock (rubato bars, week rules), the player, the map projection (NSIDC polar stereographic, EPSG:3411) and the ice drawing. The pages are plain HTML, canvas and d3; there is no build step.
- `tests/` holds a headless smoke test: deep link, 6 s of playback, the coda, the JSON export, and no sideways overflow, in Chromium at 1x, 2x and phone width, and in Firefox.

The render and export scripts are published in sonify-viz (`scripts/arctic_genre_full.py`, `scripts/arctic_genre_viz_export.py`); run the exporter with this folder's `data/` as its argument. The drum line's sound is inspired by the brass-and-drums instrumentation and marching energy of the band Meute. It uses no samples, recordings or transcriptions of their music, and is not affiliated with or endorsed by them; every note comes from the sea-ice data.

## Data and credits

- Sea ice: NSIDC Sea Ice Index, Version 4 (G02135), doi:10.7265/a98x-0f50, weekly concentration grids and regional daily extent. Derived by us; not reviewed by NSIDC.
- Ice volume: PIOMAS v2.1, Polar Science Center, University of Washington. 2026 repeats 2025 for March to September.
- Terrain: GEBCO 2025 Grid. Permanent land ice: Natural Earth glaciated areas (public domain).
- Instruments: VSCO 2 Community Edition, Versilian Studios (CC0).
- Drawing: d3 7.9.0 (ISC).

## Licence

Code: MIT. Pages, images and audio: CC BY 4.0. The data sources above keep their own terms.

Made by Graham Watt with Claude Code (Anthropic; Claude Opus 5.5), which built the data export, the pages and their tests. Claude Fable 5.2 and Gemini (Carbon, Neon and Hydrogen) reviewed them.
