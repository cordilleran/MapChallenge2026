"""Day 28, S1: daily river flow, 20 February to 10 April 2026, at gauges inside the Superior basin.

USGS: NWIS daily values (00060, cfs -> m3/s) for stream sites in HUC2 04 (NWIS takes no HUC4 list) inside the basin polygon, with qualifiers
(P provisional, e estimated, Ice). WSC: active real-time stations in the basin from ECCC GeoMet
(hydrometric-stations), then provisional daily means (parameter 6, m3/s) from the wateroffice service,
since GeoMet daily means end at 2025-12-31 (checked 2026-11-27).

Usage: python3 -I 03_gauges.py <datastore day28 dir>
Outputs: raw/usgs_dv.json, raw/wsc_stations.json, raw/wsc_daily/*.csv; derived/gauges.csv (one row per gauge-day).
"""
import csv
import io
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import geopandas as gpd
from shapely.geometry import Point

D = Path(sys.argv[1])
RAW, OUT = D / "raw", D / "derived"
UA = {"User-Agent": "habitat-research-client"}
T0, T1 = "2026-02-20", "2026-04-10"


def get(url, timeout=120):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


basin = gpd.read_file(OUT / "superior_basin.gpkg", layer="basin").geometry.iloc[0]
rows = []

# --- USGS
q = urllib.parse.urlencode({"format": "json", "huc": "04", "siteType": "ST", "parameterCd": "00060",
                            "startDT": T0, "endDT": T1, "siteStatus": "all"})
raw = get("https://waterservices.usgs.gov/nwis/dv/?" + q, timeout=300)
(RAW / "usgs_dv.json").write_bytes(raw)
for ts in json.loads(raw)["value"]["timeSeries"]:
    si = ts["sourceInfo"]
    gl = si["geoLocation"]["geogLocation"]
    lat, lon = float(gl["latitude"]), float(gl["longitude"])
    if not basin.contains(Point(lon, lat)):
        continue
    area = next((p["value"] for p in si.get("siteProperty", []) if p["name"] == "drainAreaVa"), "")
    for v in ts["values"][0]["value"]:
        val = float(v["value"])
        if val < 0:
            continue
        rows.append(dict(agency="USGS", station=si["siteCode"][0]["value"], name=si["siteName"], lat=lat, lon=lon,
                         date=v["dateTime"][:10], q_m3s=round(val * 0.0283168, 3),
                         flags=",".join(v.get("qualifiers", [])), regulated=""))
print(f"USGS series in HUC2 04 {len(json.loads(raw)['value']['timeSeries'])}; in basin {len({r['station'] for r in rows})}")

# --- WSC
minx, miny, maxx, maxy = gpd.GeoSeries([basin]).total_bounds
q = urllib.parse.urlencode({"bbox": f"{minx},{miny},{maxx},{maxy}", "STATUS_EN": "Active", "REAL_TIME": 1,
                            "f": "json", "limit": 500})
st = json.loads(get("https://api.weather.gc.ca/collections/hydrometric-stations/items?" + q))
(RAW / "wsc_stations.json").write_text(json.dumps(st))
inside = [f for f in st["features"] if basin.contains(Point(f["geometry"]["coordinates"]))]
print(f"WSC active real-time stations in bbox {len(st['features'])}, inside basin {len(inside)}")
(RAW / "wsc_daily").mkdir(exist_ok=True)
for f in inside:
    p = f["properties"]
    sid = p["STATION_NUMBER"]
    u = ("https://wateroffice.ec.gc.ca/services/real_time_data/csv/inline?" +
         urllib.parse.urlencode({"stations[]": sid, "parameters[]": 6,
                                 "start_date": f"{T0} 00:00:00", "end_date": f"{T1} 23:59:59"}))
    try:
        txt = get(u).decode("utf-8-sig")
    except Exception as e:  # noqa: BLE001 - report and continue; a missing station is a data fact
        print(f"  {sid} fetch failed: {e}", file=sys.stderr)
        continue
    (RAW / "wsc_daily" / f"{sid}.csv").write_text(txt)
    n = 0
    for r in csv.reader(io.StringIO(txt)):
        if len(r) < 7 or r[0].strip() != sid or not r[3]:
            continue
        # daily means are stamped 05:00Z = local midnight (EST); the date is the local day
        rows.append(dict(agency="WSC", station=sid, name=p["STATION_NAME"], lat=f["geometry"]["coordinates"][1],
                         lon=f["geometry"]["coordinates"][0], date=r[1][:10], q_m3s=float(r[3]),
                         flags=";".join(x for x in (r[4], r[5], r[6]) if x), regulated=""))
        n += 1
    print(f"  {sid} {p['STATION_NAME'][:40]:40s} days {n}")
    time.sleep(0.5)

with open(OUT / "gauges.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)
stations = {(r["agency"], r["station"]) for r in rows}
print(f"gauge-days {len(rows):,}; stations with data {len(stations)}")
