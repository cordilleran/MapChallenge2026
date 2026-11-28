"""Day 28, S1: median spring green-up date over the basin (MODIS MCD12Q2 v061, 500 m), 2015 to 2024, via NASA AppEEARS.

Whole MCD12Q2 granules are about 275 MB each (4 tiles x 10 years would be 11 GB), so an AppEEARS area subset
of the one layer we need (Greenup, first cycle) is requested instead. Credentials come from ~/.netrc
(urs.earthdata.nasa.gov) and go only to NASA's AppEEARS service.

Usage:
  python3 -I 06_greenup_appeears.py submit <datastore day28 dir>   -> writes raw/appeears_task.json
  python3 -I 06_greenup_appeears.py fetch  <datastore day28 dir>   -> downloads GeoTIFFs to raw/appeears/ when done
"""
import base64
import json
import netrc
import sys
import urllib.request
from pathlib import Path

import geopandas as gpd

API = "https://appeears.earthdatacloud.nasa.gov/api/"
mode, D = sys.argv[1], Path(sys.argv[2])
RAW = D / "raw"


def call(path, data=None, token=None, method=None, raw=False):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    body = json.dumps(data).encode() if isinstance(data, (dict, list)) else data
    req = urllib.request.Request(API + path, data=body, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=300) as r:
        b = r.read()
    return b if raw else json.loads(b)


def login():
    user, _, pw = netrc.netrc().authenticators("urs.earthdata.nasa.gov")
    req = urllib.request.Request(API + "login", data=b"", method="POST",
                                 headers={"Authorization": "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())["token"]


tok = login()
if mode == "submit":
    basin = gpd.read_file(D / "derived" / "superior_basin.gpkg", layer="basin").to_crs(4326)
    geo = json.loads(basin.simplify(0.02).to_json())
    task = {"task_type": "area", "task_name": "day28_superior_greenup",
            "params": {"dates": [{"startDate": "01-01-2015", "endDate": "12-31-2024"}],
                       "layers": [{"product": "MCD12Q2.061", "layer": "Greenup"},
                                  {"product": "MCD12Q2.061", "layer": "QA_Overall"}],
                       "output": {"format": {"type": "geotiff"}, "projection": "geographic"},
                       "geo": geo}}
    r = call("task", task, tok)
    (RAW / "appeears_task.json").write_text(json.dumps(r))
    print("submitted", r)
else:
    tid = json.loads((RAW / "appeears_task.json").read_text())["task_id"]
    st = call(f"status/{tid}", token=tok)
    print("status", st.get("status", st))
    if st.get("status") == "done" or "files" not in st and call(f"task/{tid}", token=tok).get("status") == "done":
        out = RAW / "appeears"
        out.mkdir(exist_ok=True)
        for f in call(f"bundle/{tid}", token=tok)["files"]:
            if f["file_name"].endswith(".tif"):
                p = out / Path(f["file_name"]).name
                if not p.exists():
                    p.write_bytes(call(f"bundle/{tid}/{f['file_id']}", token=tok, raw=True))
        print("files", len(list(out.glob("*.tif"))))
