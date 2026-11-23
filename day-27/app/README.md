# Day 27 app

The React + D3 page for Day 27. Build steps, sources and design notes are in `../README.md`.

- `src/map/HydroMap.tsx`: the map (three canvases and an SVG layer)
- `src/charts/Strips.tsx`: the two EDA strips
- `src/map/GaugeCard.tsx`: the gauge card
- `src/map/Legend.tsx`: the legend
- `src/data.ts`: data types and the shared encodings
- `scripts/build_basemap.py`: relief, tints, hillshade, rivers, basins, divides, labels
- `scripts/build_pulse.py`: donor gauges for the river pulse
