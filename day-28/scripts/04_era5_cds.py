"""Day 28, S1: snow and storm fields over the Superior basin, 28 February to 5 April 2026, from the Copernicus CDS.

ERA5-Land (0.1 deg), 00/06/12/18 UTC: snow water equivalent, snow cover, snow depth, 2 m temperature,
snowfall and total precipitation (accumulated from 00 UTC; the day's total is the next day's 00 UTC value).
ERA5 single levels (0.25 deg), hourly: 10 m wind u/v, instantaneous 10 m gust, total precipitation, snowfall.
Daily fields, not monthly means, so the 2022-24 monthly-accumulation fault does not apply.

Usage: python3 -I 04_era5_cds.py <datastore day28 dir>      (needs ~/.cdsapirc)
"""
import sys
from pathlib import Path

import cdsapi

RAW = Path(sys.argv[1]) / "raw"
AREA = [51.0, -93.5, 45.5, -83.0]  # N, W, S, E (basin bounds -93.21, 45.73, -83.17, 50.78, padded)
DAYS = {"2026-02": ["28"], "2026-03": [f"{d:02d}" for d in range(1, 32)], "2026-04": [f"{d:02d}" for d in range(1, 6)]}
c = cdsapi.Client()

for ym, days in DAYS.items():
    y, m = ym.split("-")
    out = RAW / f"era5land_{y}{m}.nc"
    if not out.exists():
        c.retrieve("reanalysis-era5-land", {
            "variable": ["snow_depth_water_equivalent", "snow_cover", "snow_depth", "2m_temperature",
                         "snowfall", "total_precipitation"],
            "year": y, "month": m, "day": days, "time": ["00:00", "06:00", "12:00", "18:00"],
            "area": AREA, "data_format": "netcdf", "download_format": "unarchived"}, str(out))
        print("wrote", out)
    out = RAW / f"era5sl_{y}{m}.nc"
    if not out.exists():
        c.retrieve("reanalysis-era5-single-levels", {
            "product_type": ["reanalysis"],
            "variable": ["10m_u_component_of_wind", "10m_v_component_of_wind", "instantaneous_10m_wind_gust",
                         "total_precipitation", "snowfall", "2m_temperature"],
            "year": y, "month": m, "day": days, "time": [f"{h:02d}:00" for h in range(24)],
            "area": AREA, "data_format": "netcdf", "download_format": "unarchived"}, str(out))
        print("wrote", out)
