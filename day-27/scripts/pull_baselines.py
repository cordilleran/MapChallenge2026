"""Day 27 round 2: the extra gauge records the page needs. Rerun-safe: an existing output is kept.

    python3 -I pull_baselines.py GRID2021_DIR OUT_DIR

GRID2021_DIR holds the 2021 daily pull (hydat_bc_stations.csv, usgs_wa_stations.csv).
Writes to OUT_DIR:
  wa_sites.csv          USGS site table with drainage area (sq mi), from the NWIS site service (expanded)
  wa_dv_1991_2020.csv   USGS daily mean discharge (cfs), 1991-2020, for every WA gauge in the 2021 pull
  wa_iv_2021.csv        USGS 15-minute discharge (cfs), 2021-10-25 to 2021-12-10, in local time as served (tz column: PDT to 7 Nov, then PST)
  bc_dv_1991_2020.csv   HYDAT daily flow (m3/s), 1991-2020, for every BC gauge in the 2021 pull (local HYDAT)
  bc_instant_peaks_2021.csv  HYDAT 2021 annual instantaneous maximum flow with date and time
Sources: USGS NWIS (US public domain); HYDAT (Water Survey of Canada, Open Government Licence - Canada).
"""
import contextlib
import csv
import os
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

grid, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
HYDAT = f"file:{os.environ.get('HYDAT_SQLITE') or sys.exit('set HYDAT_SQLITE to the path of Hydat.sqlite3')}?mode=ro"   # path to Hydat.sqlite3 (Water Survey of Canada), opened read-only
UA = {"User-Agent": "mc26-day27/0.1"}
bc_ids = sorted(r["station"] for r in csv.DictReader(open(grid / "hydat_bc_stations.csv")))
wa_ids = sorted(r["site_no"] for r in csv.DictReader(open(grid / "usgs_wa_stations.csv")))


@contextlib.contextmanager
def staged(f):
    """Write to f.part and rename to f only when the block finishes, so an interrupted pull leaves no short file
    that a rerun would keep."""
    tmp = f.with_name(f.name + ".part")
    with open(tmp, "w", newline="", encoding="utf-8") as fh:
        yield fh
    tmp.replace(f)


def get(url):
    for attempt in range(4):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300).read().decode()
        except Exception as e:  # a slow or dropped response: back off and retry
            print("retry", attempt + 1, e, file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(url)


def rdb(text):
    """Rows of a USGS RDB response as dicts (comment lines and the column-width line dropped)."""
    hdr = None
    for line in text.splitlines():
        if line.startswith("#") or not line.strip():
            continue
        p = line.split("\t")
        if hdr is None:
            hdr = p
            continue
        if p[0] == "5s" or p[0].endswith("s") and p[0][:-1].isdigit():
            continue
        yield dict(zip(hdr, p))


def batches(ids, n):
    for i in range(0, len(ids), n):
        yield ids[i:i + n]


f = out / "wa_sites.csv"
if not f.exists():
    rows = []
    for b in batches(wa_ids, 100):
        rows += [r for r in rdb(get(f"https://waterservices.usgs.gov/nwis/site/?format=rdb&siteOutput=expanded&sites={','.join(b)}"))]
    with staged(f) as fh:
        w = csv.writer(fh)
        w.writerow(["site_no", "name", "lat", "lon", "drain_area_sqmi", "huc"])
        for r in rows:
            w.writerow([r["site_no"], r["station_nm"], r["dec_lat_va"], r["dec_long_va"], r.get("drain_area_va", ""), r.get("huc_cd", "")])
    print("wa_sites", len(rows))


def usgs_series(service, start, end, fname, step, extra=""):
    f = out / fname
    if f.exists():
        return
    n = 0
    with staged(f) as fh:
        w = csv.writer(fh)
        w.writerow(["site_no", "datetime", "tz", "flow_cfs", "qualifier"])
        for b in batches(wa_ids, step):
            t = get(f"{service}?format=rdb&sites={','.join(b)}&startDT={start}&endDT={end}&parameterCd=00060{extra}")
            for r in rdb(t):
                vc = [k for k in r if k.endswith("_00060" + ("_00003" if "dv" in service else ""))]
                if not vc:
                    continue
                # a site can serve more than one discharge series (e.g. two sensors); keep the first non-empty
                for k in vc:
                    if r[k] not in ("", "Ice", "Eqp", "Ssn", "Bkw", "Dis", "Mnt", "***"):
                        w.writerow([r["site_no"], r["datetime"], r.get("tz_cd", ""), r[k], r.get(k + "_cd", "")])
                        n += 1
                        break
    print(fname, n)


usgs_series("https://waterservices.usgs.gov/nwis/dv/", "1991-01-01", "2020-12-31", "wa_dv_1991_2020.csv", 20, "&statCd=00003")
usgs_series("https://nwis.waterservices.usgs.gov/nwis/iv/", "2021-10-25", "2021-12-10", "wa_iv_2021.csv", 10)

c = sqlite3.connect(HYDAT, uri=True)
f = out / "bc_dv_1991_2020.csv"
if not f.exists():
    cols = ",".join(f"FLOW{i}" for i in range(1, 32))
    n = 0
    with staged(f) as fh:
        w = csv.writer(fh)
        w.writerow(["station", "date", "flow_m3s"])
        q = f"select STATION_NUMBER,YEAR,MONTH,NO_DAYS,{cols} from DLY_FLOWS where YEAR between 1991 and 2020 and STATION_NUMBER in ({','.join('?' * len(bc_ids))}) order by 1,2,3"
        for row in c.execute(q, bc_ids):
            for d in range(1, row[3] + 1):
                v = row[3 + d]
                if v is not None:
                    w.writerow([row[0], f"{row[1]}-{row[2]:02d}-{d:02d}", v])
                    n += 1
    print("bc_dv", n)
f = out / "bc_instant_peaks_2021.csv"
if not f.exists():
    rows = c.execute(f"select STATION_NUMBER,MONTH,DAY,HOUR,MINUTE,TIME_ZONE,PEAK,SYMBOL from ANNUAL_INSTANT_PEAKS where YEAR=2021 and DATA_TYPE='Q' and PEAK_CODE='H' and STATION_NUMBER in ({','.join('?' * len(bc_ids))})", bc_ids).fetchall()
    with staged(f) as fh:
        w = csv.writer(fh)
        w.writerow(["station", "month", "day", "hour", "minute", "tz", "peak_m3s", "symbol"])
        w.writerows(rows)
    print("bc_peaks", len(rows))
