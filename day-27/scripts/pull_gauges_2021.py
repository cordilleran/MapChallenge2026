"""Daily streamflow for calendar 2021, southern BC (HYDAT, local copy) and northwest Washington (USGS NWIS daily values).
    python3 -I pull_gauges_2021.py OUTDIR
Writes OUTDIR/hydat_bc_2021_daily.csv, hydat_bc_stations.csv, usgs_wa_2021_daily.csv, usgs_wa_stations.csv.
HYDAT: Water Survey of Canada, Open Government Licence - Canada; provisional data carry a symbol (A, B, E, ...), kept as a column.
USGS: public-domain US government data (NWIS); approved/provisional status kept as a column. Neither source is mixed with modelled data.
Copied 2026-11-22 from the Grid-2021 sonification, where it made the same files; the HYDAT path is now an environment variable."""
import csv, os, sqlite3, sys, urllib.request
from pathlib import Path
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
HYDAT = f"file:{os.environ.get('HYDAT_SQLITE') or sys.exit('set HYDAT_SQLITE to the path of Hydat.sqlite3')}?mode=ro"
BC_BOX = dict(lat=(48.2, 51.6), lon=(-126.5, -117.0))
c = sqlite3.connect(HYDAT, uri=True)
st = c.execute("""select distinct s.STATION_NUMBER,s.STATION_NAME,s.LATITUDE,s.LONGITUDE,s.DRAINAGE_AREA_GROSS,s.RHBN,s.REAL_TIME
 from STATIONS s join DLY_FLOWS d on d.STATION_NUMBER=s.STATION_NUMBER
 where s.PROV_TERR_STATE_LOC='BC' and d.YEAR=2021 and s.LATITUDE between ? and ? and s.LONGITUDE between ? and ?""",
 (*BC_BOX["lat"], *BC_BOX["lon"])).fetchall()
ids = {r[0] for r in st}
with open(OUT / "hydat_bc_stations.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["station", "name", "lat", "lon", "area_km2", "rhbn", "real_time"]); w.writerows(st)
cols = ",".join(f"FLOW{i},FLOW_SYMBOL{i}" for i in range(1, 32))
n = 0
with open(OUT / "hydat_bc_2021_daily.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["station", "date", "flow_m3s", "symbol"])
    for row in c.execute(f"select STATION_NUMBER,MONTH,NO_DAYS,{cols} from DLY_FLOWS where YEAR=2021 order by STATION_NUMBER,MONTH"):
        if row[0] not in ids: continue
        for d in range(1, row[2] + 1):
            v, s = row[3 + 2 * (d - 1)], row[4 + 2 * (d - 1)]
            w.writerow([row[0], f"2021-{row[1]:02d}-{d:02d}", "" if v is None else v, s or ""]); n += 1
print("HYDAT stations", len(ids), "daily rows", n)
def get(url): return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "grid-2021/0.1"}), timeout=120).read().decode()
sites = {}
for box in ("-124.8,46.0,-120.5,49.0", "-120.5,47.5,-117.0,49.0"):
    t = get(f"https://nwis.waterservices.usgs.gov/nwis/site/?format=rdb&bBox={box}&siteType=ST&parameterCd=00060&hasDataTypeCd=dv&startDt=2021-01-01&endDt=2021-12-31&siteStatus=all")
    rows = [l.split("\t") for l in t.splitlines() if not l.startswith("#")][2:]
    for r in rows: sites[r[1]] = (r[2], r[4], r[5])
with open(OUT / "usgs_wa_stations.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["site_no", "name", "lat", "lon"]); [w.writerow([k, *v]) for k, v in sites.items()]
n = 0; got = set()
with open(OUT / "usgs_wa_2021_daily.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["site_no", "date", "flow_cfs", "qualifier"])
    ks = sorted(sites)
    for i in range(0, len(ks), 25):
        t = get(f"https://nwis.waterservices.usgs.gov/nwis/dv/?format=rdb&sites={','.join(ks[i:i+25])}&startDT=2021-01-01&endDT=2021-12-31&parameterCd=00060&statCd=00003")
        hdr = None
        for l in t.splitlines():
            if l.startswith("#"): continue
            p = l.split("\t")
            if hdr is None: hdr = p; continue
            if p[0] == "5s" or len(p) < 5: continue
            d = dict(zip(hdr, p)); vc = [h for h in hdr if h.endswith("_00060_00003")]; qc = [h for h in hdr if h.endswith("_00060_00003_cd")]
            w.writerow([d["site_no"], d["datetime"], d[vc[0]], d[qc[0]] if qc else ""]); n += 1; got.add(d["site_no"])
print("USGS sites listed", len(sites), "with data", len(got), "daily rows", n)
