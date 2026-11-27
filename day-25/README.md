# Day 25 · Is this a map?: The thinning line

*A drum line on the Arctic seas, 1979 to 2026.* Ten drummers stand on ten Arctic seas. Each plays while its sea holds ice and falls silent below 15 percent of its own maximum, so the music is a map of where the ice is, heard week by week. The page plays the piece and draws the same data: a polar map with the drummers on it, a score, and the sea-ice record under the sound. The page is `site/day-25.qmd`, with the listening page in `site/day25/`.

## What you hear, and what drives it

One ice year lasts 16 seconds and starts in late October, so each September falls near the end of its bar. The piece runs 48 years, then a short coda, in 13 minutes 33 seconds.

| Voice | Data | Rule |
|---|---|---|
| Ten sea drummers (tuned snares, placed left to right by longitude) | Weekly sea-ice extent in each sea, as a share of that sea's own 1979 to 2026 maximum | More notes the more ice (a Euclidean pattern of 2 to 9 hits in 16), looser timing as the sea opens, silent below 15 % |
| The wheel: eight drums at the pole (timpani to triangle) | Total Arctic extent, the clock of *The Wheel* | As the ice shrinks the outer drums drop first, then the next pair in |
| Trumpet | Total open water | Enters above 30 % open water, higher as more opens |
| Trombone | Total open water | Joins above 55 %, faint at first and full by about 85 % |
| Pad (the tune) | Ice volume, PIOMAS | One note every two months; low while the ice is thick, rising as it thins |
| Floor (the drone): bass drum and a low C | Ice volume, averaged over 12 months | Full above 24 thousand km³, silent below 14 |
| The room | Ice extent | Short and dark while the ice is wide, long and bright as it opens |

The piece opens with a 28-second prelude built from the average year of 1979 to 1988: the floor and pad come in, then the wheel, then the drummers join one every two seconds around the pole, each at its own average ice. It closes with a coda of six October days, the wheel restarting thin and the pad holding a high open fifth.

## Checks

- The page's data are exported from the render's own event score. The export checks that every event in the score reaches the page (31,977 in, 31,977 out), that the wheel's notes per year match the score in all 48 years, and that the prelude's hits sit on each drummer's pattern from its entry.
- The 48 years of this take match the take without the prelude event for event, shifted by 28 seconds.
- Headless smoke test in Chromium (1x, 2x, phone width) and Firefox: deep link, 6 s of playback, prelude, coda, the JSON export, no sideways overflow.

## Limits

- Extent says where ice is, not how thick; thickness reaches the sound only through PIOMAS volume, which is a model, not a measurement. PIOMAS for March to September 2026 repeats 2025.
- Each sea's 15 % cut is against its own maximum, so a drummer's silence is a local measure; it is not the 15 % concentration edge NSIDC uses for extent.
- Permanent land ice is drawn fixed from Natural Earth; its change is not shown.
- A rebuild depends on the data as NSIDC and PIOMAS serve them on the day; later revisions could change it. Compare against the checksums below.

## Reproduce

The render and page-data scripts are in [sonify-viz](https://github.com/cordilleran/sonify-viz) (MPL 2.0), commit `e619683`. They rebuilt this take byte for byte on 26 November 2026, from a clean clone and a fresh data download.

```bash
git clone https://github.com/cordilleran/sonify-viz && cd sonify-viz && git checkout e619683
pip install -r requirements.txt          # Python 3.13; also needs ffmpeg
cd scripts
python fetch_samples.py                  # VSCO 2 CE instruments, about 500 MB, into samples/
python fetch_arctic.py                   # NSIDC extent, PIOMAS volume -> data/arctic/arctic_daily.json
python arctic_genre_full.py drumline --prelude roll    # about 2 minutes and 9.5 GB of memory
python arctic_genre_viz_export.py OUT_DIR              # the page data, drumline.json
```

SHA-256 of the results (WAV and JSON in `rendered/arctic/genre/` and `OUT_DIR`, MP3 here in `site/day25/audio/`):

| File | SHA-256 |
|---|---|
| `arctic_genre_drumline_full_v3.wav` | `aa6a8aeff96fcdacc4f1d9040405523a8abbb43b7cdbab695f53c1db045f615c` |
| `arctic-genre-drumline-full-v3.mp3` | `ed76592091125b275471b7bb303efc543d9a2a545db039699719faafe61b83bb` |
| `drumline.json` | `ab59f920d5499fb0e1c7c7b2a1ddd9e14ac662777fa7d98b663b7991246539ef` |

The MP3 depends on your ffmpeg build, so compare the WAV first.

## Credit

The drum line's sound is inspired by the brass-and-drums instrumentation and marching energy of the band Meute. It uses no samples, recordings or transcriptions of their music, and is not affiliated with or endorsed by them. The instruments are VSCO 2 Community Edition samples, and every note comes from the sea-ice data.

## Sources and licence

- Sea ice: NSIDC Sea Ice Index, Version 4 (G02135), doi:10.7265/a98x-0f50, weekly concentration grids and regional daily extent. Derived by me; not reviewed by NSIDC.
- Ice volume: PIOMAS v2.1, Polar Science Center, University of Washington.
- Terrain: GEBCO 2025 Grid. Permanent land ice: Natural Earth glaciated areas (public domain).
- Instruments: VSCO 2 Community Edition, Versilian Studios (CC0). Drawing: d3 7.9.0 (ISC).
- Code MIT; page, images and audio CC BY 4.0.

I chose the theme, the voices and the changes along the way (the trombone, the named drums, the year dials, the prelude). Claude Code (Anthropic; Claude Opus 5.5) built the render, the data export, the page and its tests. Claude Fable 5.2 and Gemini (Carbon, Neon and Hydrogen, through Antigravity) reviewed the page and its code.
