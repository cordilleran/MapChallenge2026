"""Day 27 gauges: November and early December 2021 against the week before and against normal.

    python3 -I build_gauges.py GRID2021_DIR RAW_DIR OUT_JSON

GRID2021_DIR: the 2021 daily pull (Grid-2021: hydat_bc_2021_daily.csv, usgs_wa_2021_daily.csv, station tables).
RAW_DIR: pull_baselines.py output (1991-2020 daily flows, USGS site table, 2021 HYDAT instantaneous peaks).

Per gauge and day of the window (1 November to 7 December 2021):
  q      daily mean flow, m3/s (USGS cfs x 0.0283168)
  rise   the Grid-2021 Figure 4.1 ratio: flow over the median of the 7 days before (needs 5 of them);
         a hit is rise >= 1.5. Missing days stay missing.
  norm   flow over the normal for that week of the year: the median of all 1991-2020 daily flows within
         3 days of the same calendar day (7-day window x up to 30 years), needing 10 years with data in the window.
Units and rounding: q to 3 significant figures, ratios to 2 decimals; null where missing.
"""
import collections
import csv
import os
import datetime as dt
import json
import math
import sqlite3
import statistics
import sys
from pathlib import Path

grid, raw, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
HYDAT = f"file:{os.environ.get('HYDAT_SQLITE') or sys.exit('set HYDAT_SQLITE to the path of Hydat.sqlite3')}?mode=ro"   # path to Hydat.sqlite3 (Water Survey of Canada), opened read-only
CFS = 0.0283168
START, END = dt.date(2021, 11, 1), dt.date(2021, 12, 7)
DAYS = [START + dt.timedelta(days=k) for k in range((END - START).days + 1)]
MIN_YEARS = 10
# Man-made channels, not rivers: canals, flumes and diversion channels (named as such in the station tables)
EXCLUDE = {"12435500", "12089208", "12101100", "12098920", "08GC005", "08GC006", "08HD026"}
# WA regulation: NWIS has no flag. These gauges sit below a dam, diversion or regulated lake outlet, entered by hand
# from the station names and the dams on each river (Columbia, Pend Oreille, Spokane, Okanogan, Chelan; Skagit below
# Ross, Diablo and Gorge; Baker below the Baker dams; Cedar below Chester Morse Lake; Sultan below Culmback; South
# Fork Tolt; Green below Howard Hanson; Cowlitz below Mayfield; Big Quilcene below its diversion). Headwater gauges
# on those rivers, above the dams, are not in the list.
WA_REGULATED = {
    "12052210", "12105900", "12106700", "12113000", "12113150", "12113344", "12116400", "12116500",
    "12117500", "12117600", "12119000", "12137800", "12138160", "12147600", "12148000", "12178000",
    "12179000", "12181000", "12193400", "12194000", "12200500", "12395500", "12396500", "12398600",
    "12422000", "12422500", "12426000", "12433000", "12436500", "12438000", "12439500", "12445000",
    "12447200", "12450700", "12452500", "12453700", "14233500", "14238000", "14243000", "14246900",
}


def sig3(v):
    return None if v is None else float(f"{v:.3g}")


def read_daily(path, key, val, scale):
    s = collections.defaultdict(dict)
    for r in csv.DictReader(open(path)):
        try:
            s[r[key]][dt.date.fromisoformat(r[val[0]][:10])] = float(r[val[1]]) * scale
        except ValueError:  # repeated header lines in USGS pulls, empty or coded values
            continue
    return s


SMALL = {"at", "near", "above", "below", "of", "the", "and", "in", "to", "on", "abv", "blw", "nr"}


def tidy(name):
    words = name.title().split(" ")
    words = [w.lower() if i and w.lower() in SMALL else w for i, w in enumerate(words)]
    if len(words) > 1 and words[-1] in ("Wa", "Or", "Id"):
        words[-1] = words[-1].upper()
    return " ".join(words)


def normals(hist):
    """day-of-year (non-leap numbering, 29 Feb folded into 28 Feb) -> list of (year, flow)."""
    by = collections.defaultdict(list)
    for d, v in hist.items():
        doy = (dt.date(2021, d.month, min(d.day, 28) if d.month == 2 else d.day) - dt.date(2021, 1, 1)).days
        by[doy].append((d.year, v))
    return by


def window(by, day):
    """All baseline daily flows within 3 days of the calendar day, and how many years they come from."""
    doy = (day - dt.date(2021, 1, 1)).days
    vals, years = [], set()
    for k in range(-3, 4):
        for y, v in by.get((doy + k) % 365, ()):
            vals.append(v)
            years.add(y)
    return sorted(vals), len(years)


def percentile(vals, v):
    """Share of the baseline window below v, in whole percent; 101 when v exceeds the window's maximum."""
    if v > vals[-1]:
        return 101
    below = sum(1 for x in vals if x < v) + 0.5 * sum(1 for x in vals if x == v)
    return min(100, int(100 * below / len(vals)))


# 2021 daily flows
bc21 = read_daily(grid / "hydat_bc_2021_daily.csv", "station", ("date", "flow_m3s"), 1.0)
wa21 = read_daily(grid / "usgs_wa_2021_daily.csv", "site_no", ("date", "flow_cfs"), CFS)
# 1991-2020
bch = read_daily(raw / "bc_dv_1991_2020.csv", "station", ("date", "flow_m3s"), 1.0)
wah = read_daily(raw / "wa_dv_1991_2020.csv", "site_no", ("datetime", "flow_cfs"), CFS)

bc_meta = {r["station"]: r for r in csv.DictReader(open(grid / "hydat_bc_stations.csv"))}
wa_meta = {r["site_no"]: r for r in csv.DictReader(open(raw / "wa_sites.csv"))}
c = sqlite3.connect(HYDAT, uri=True)
regulated = {s: bool(r) for s, r in c.execute("select STATION_NUMBER, REGULATED from STN_REGULATION")}
peaks = {r["station"]: r for r in csv.DictReader(open(raw / "bc_instant_peaks_2021.csv"))}

gauges = []
def por(station):
    """Full HYDAT period of record, for BC gauges with under 10 years in 1991-2020."""
    cols = ",".join(f"FLOW{i}" for i in range(1, 32))
    h = {}
    for row in c.execute(f"select YEAR,MONTH,NO_DAYS,{cols} from DLY_FLOWS where STATION_NUMBER=? and YEAR<2021", (station,)):
        for d in range(1, row[2] + 1):
            if row[2 + d] is not None:
                h[dt.date(row[0], row[1], d)] = row[2 + d]
    return h


hourly_dir = out.parent / "iv"
hourly_dir.mkdir(parents=True, exist_ok=True)
iv = collections.defaultdict(lambda: collections.defaultdict(list))   # site -> hour index -> flows
t0 = dt.datetime(2021, 11, 1)
for r in csv.DictReader(open(raw / "wa_iv_2021.csv")):
    try:
        t = dt.datetime.fromisoformat(r["datetime"]) - dt.timedelta(hours=1 if r["tz"] == "PDT" else 0)   # to PST
        v = float(r["flow_cfs"]) * CFS
    except ValueError:
        continue
    k = int((t - t0).total_seconds() // 3600)
    if 0 <= k < len(DAYS) * 24:
        iv[r["site_no"]][k].append(v)

for src, series, hist, meta in (("BC", bc21, bch, bc_meta), ("WA", wa21, wah, wa_meta)):
    for gid, s in sorted(series.items()):
        if not any(d in s for d in DAYS) or gid not in meta or gid in EXCLUDE:
            continue
        m = meta[gid]
        h, base = hist.get(gid, {}), "1991-2020"
        if src == "BC" and len({d.year for d in h if d.month in (11, 12)}) < MIN_YEARS:
            h, base = por(gid), "record"
        by = normals(h)
        q, rise, norm, pc, nq = [], [], [], [], []
        for d in DAYS:
            v = s.get(d)
            prev = [s[d - dt.timedelta(days=j)] for j in range(1, 8) if d - dt.timedelta(days=j) in s]
            q.append(sig3(v))
            if v is None or len(prev) < 5:
                rise.append(None)
            else:
                med = statistics.median(prev)
                # needs flow and a median above 0: Figure 4.1's 0 >= 1.5 x 0 counted a dry canal as rising (the Grid-2021 count of 290 on 15 November included one)
                rise.append(math.floor(100 * v / med) / 100 if med > 0 and v > 0 else None)   # floored, so 1.4996 is not a rise
            vals, years = window(by, d)
            n = statistics.median(vals) if years >= MIN_YEARS and vals else None
            nq.append(sig3(n))
            norm.append(round(v / n, 2) if v is not None and n and n > 0 else None)
            pc.append(percentile(vals, v) if v is not None and n is not None else None)
        if src == "BC":
            area = float(m["area_km2"]) if m["area_km2"] not in ("", "None") else None
        else:
            area = float(m["drain_area_sqmi"]) * 2.58999 if m["drain_area_sqmi"] else None
        reg = regulated.get(gid) if src == "BC" else gid in WA_REGULATED
        if all(v is None for v in norm):
            base = None
        mean = statistics.fmean(h.values()) if len(h) > 365 * MIN_YEARS else None
        rec = dict(id=gid, name=tidy(m["name"]), src=src, lat=round(float(m["lat"]), 4), lon=round(float(m["lon"]), 4),
                   area=None if area is None else round(area), reg=bool(reg), base=base, maf=sig3(mean),
                   q=q, rise=rise, norm=norm, pc=pc, nq=nq)
        if src == "WA" and gid in iv:
            hrs = [round(statistics.fmean(iv[gid][k]), 2) if iv[gid].get(k) else None for k in range(len(DAYS) * 24)]
            if sum(v is not None for v in hrs) > len(hrs) * 0.5:
                json.dump(dict(id=gid, start="2021-11-01T00:00-08:00", step="1h", q=hrs), open(hourly_dir / f"WA-{gid}.json", "w"), separators=(",", ":"))
                rec["hourly"] = True
        p = peaks.get(gid)
        if p and p["month"] and p["hour"] not in ("", None):
            pd_ = dt.date(2021, int(p["month"]), int(p["day"]))
            if START <= pd_ <= END:
                # HYDAT gives each peak's time zone (PST for most, MST for a few eastern gauges); the card shows PST
                shift = {"PST": 0, "MST": -1}
                if p["tz"] not in shift:
                    sys.exit(f"peak time zone {p['tz']!r} at {gid}: add it to the conversion")
                t = dt.datetime(2021, pd_.month, pd_.day, int(p["hour"]), int(p["minute"] or 0)) + dt.timedelta(hours=shift[p["tz"]])
                rec["ipk"] = dict(day=(t.date() - START).days, h=t.hour, m=t.minute, q=sig3(float(p["peak_m3s"])))
        gauges.append(rec)

hits = [sum(1 for g in gauges if g["rise"][i] is not None and g["rise"][i] >= 1.5) for i in range(len(DAYS))]
print("rising per day", hits)
out.parent.mkdir(parents=True, exist_ok=True)
json.dump(dict(source="HYDAT (Water Survey of Canada); USGS NWIS", start=START.isoformat(), days=len(DAYS),
               rule="rise: flow / median of the 7 days before; a hit is >= 1.5",
               normal_median="nq: median of 1991-2020 daily flows within 3 days of the calendar day (m3/s)",
               normal=f"norm: flow / median of 1991-2020 daily flows within 3 days of the calendar day (>= {MIN_YEARS} years)",
               gauges=gauges), open(out, "w"), separators=(",", ":"))
nn = sum(1 for g in gauges if any(v is not None for v in g["norm"]))
print(f"gauges {len(gauges)} (BC {sum(g['src'] == 'BC' for g in gauges)}, WA {sum(g['src'] == 'WA' for g in gauges)}); "
      f"with a normal {nn}; hits on 15 Nov {hits[14]}, max {max(hits)} on day {hits.index(max(hits)) + 1}; "
      f"BC instantaneous peaks in window {sum('ipk' in g for g in gauges)}; hourly WA {sum('hourly' in g for g in gauges)}; "
      f"record-length fallback {sum(g['base'] == 'record' for g in gauges)}; regulated {sum(g['reg'] for g in gauges)}; wrote {out} ({out.stat().st_size // 1024} KB)")
