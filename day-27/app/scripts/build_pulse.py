"""Day 27 river pulse: give HydroRIVERS reaches a donor gauge, so their width can follow that gauge day by day.

    python -I scripts/build_pulse.py .build/reaches.json public/data/gauges.json public/data/base

Method:
  1. Snap: a gauge sits on the reach within 2 km whose upland area is within a factor of 2 of the gauge's
     drainage area (closest in log area, then in distance). Gauges under 5 km2 cannot snap (reaches start at 10).
  2. Spread: from its reach, a gauge's signal runs downstream and upstream through the network while the reach's
     upland area stays within a factor of 3 of the gauge's. It never enters a reach that lies in a lake or
     reservoir of 1 km2 or more (HydroLAKES), so it does not cross a dam pool. No basin fallback.
  3. A reach reached by more than one gauge takes the one closest in log area.
  4. On the page: estimated flow = reach mean flow (HydroRIVERS DIS_AV_CMS) x donor flow / donor mean flow
     (1991-2020 or record mean). On a normal day the reach keeps its mean-flow width, so HydroRIVERS bias cancels.
Writes, for reaches draining 300 km2 or more: rivers_static.json (no donor, compacted by class and tier) and
pulse.json (with a donor, grouped by donor and flow step, each group with its median mean flow). Reaches of
10 to 300 km2 go to fine/<lon>_<lat>.json, one file per 1-degree cell (the page loads them when zoomed in), with
fine/index.json listing the cells.
Also writes rivlabels_g.json: a label line for each gauged river, traced up and down from the gauge's reach.
"""
import collections
import json
import math
import sys
from pathlib import Path

import numpy as np

reaches_path, gauges_path, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
DIS_BREAKS = [0, 10, 30, 100, 300, 1000, 1e9]
SNAP_KM, SNAP_AREA, SPREAD_AREA = 2.0, 2.0, 3.0

rv = json.load(open(reaches_path))["features"]
gauges = json.load(open(gauges_path))["gauges"]
lakes = json.load(open(out / "lakes.json"))["features"]
names = json.load(open(reaches_path.parent / "river_names.json"))
by_id = {f["properties"]["HYRIV_ID"]: f for f in rv}
up = collections.defaultdict(list)
for f in rv:
    up[f["properties"]["NEXT_DOWN"]].append(f["properties"]["HYRIV_ID"])


def rings(geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    return [np.array(p[0]) for p in polys]   # outer rings; lake islands are not needed for a midpoint test


def inside(pt, ring):
    x, y = pt
    xs, ys = ring[:, 0], ring[:, 1]
    x2, y2 = np.roll(xs, -1), np.roll(ys, -1)
    cross = ((ys > y) != (y2 > y)) & (x < (x2 - xs) * (y - ys) / np.where(y2 - ys == 0, 1e-12, y2 - ys) + xs)
    return bool(np.count_nonzero(cross) % 2)


def ring_km2(r):
    x, y = r[:, 0] * 111.32 * math.cos(math.radians(r[:, 1].mean())), r[:, 1] * 110.57
    return abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2


lake_rings = [r for f in lakes for r in rings(f["geometry"]) if ring_km2(r) >= 1]
lake_boxes = np.array([(r[:, 0].min(), r[:, 1].min(), r[:, 0].max(), r[:, 1].max()) for r in lake_rings])


def in_lake(f):
    c = f["geometry"]["coordinates"]
    mid = c[len(c) // 2]
    hit = np.nonzero((lake_boxes[:, 0] <= mid[0]) & (mid[0] <= lake_boxes[:, 2]) & (lake_boxes[:, 1] <= mid[1]) & (mid[1] <= lake_boxes[:, 3]))[0]
    return any(inside(mid, lake_rings[i]) for i in hit)


lake_reach = {f["properties"]["HYRIV_ID"] for f in rv if in_lake(f)}

# Segments of every reach, for snapping (km in a local equirectangular frame)
seg_id, ax, ay, bx, by_ = [], [], [], [], []
for f in rv:
    c = f["geometry"]["coordinates"]
    for (x0, y0), (x1, y1) in zip(c[:-1], c[1:], strict=True):
        seg_id.append(f["properties"]["HYRIV_ID"]); ax.append(x0); ay.append(y0); bx.append(x1); by_.append(y1)
seg_id, ax, ay, bx, by_ = map(np.array, (seg_id, ax, ay, bx, by_))


def near_reaches(lon, lat):
    kx, ky = 111.32 * math.cos(math.radians(lat)), 110.57
    px, py = 0.0, 0.0
    x0, y0, x1, y1 = (ax - lon) * kx, (ay - lat) * ky, (bx - lon) * kx, (by_ - lat) * ky
    dx, dy = x1 - x0, y1 - y0
    t = np.clip(((px - x0) * dx + (py - y0) * dy) / np.maximum(dx * dx + dy * dy, 1e-12), 0, 1)
    d = np.hypot(x0 + t * dx - px, y0 + t * dy - py)
    best = {}
    for i in np.nonzero(d <= SNAP_KM)[0]:
        rid = int(seg_id[i])
        best[rid] = min(best.get(rid, 9e9), float(d[i]))
    return best


snapped, reasons = {}, collections.Counter()
for gi, g in enumerate(gauges):
    if not g.get("maf") or not g.get("area"):
        reasons["no mean flow or area"] += 1
        continue
    if g["area"] < 10 / SNAP_AREA:
        reasons["under 5 km2"] += 1
        continue
    cand = [(abs(math.log(by_id[r]["properties"]["UPLAND_SKM"] / g["area"])), d, r)
            for r, d in near_reaches(g["lon"], g["lat"]).items()
            if 1 / SNAP_AREA <= by_id[r]["properties"]["UPLAND_SKM"] / g["area"] <= SNAP_AREA and r not in lake_reach]
    if not cand:
        reasons["no reach within 2 km and 2x area"] += 1
        continue
    snapped[gi] = min(cand)[2]
    reasons["snapped"] += 1

# Spread through the network within 3x area, never through a lake reach
donor = {}   # reach -> (log-area distance, gauge index)
for gi, r0 in snapped.items():
    a = gauges[gi]["area"]
    seen, stack = set(), [r0]
    while stack:
        r = stack.pop()
        if r in seen or r not in by_id or r in lake_reach:
            continue
        seen.add(r)
        ua = by_id[r]["properties"]["UPLAND_SKM"]
        if not (1 / SPREAD_AREA <= ua / a <= SPREAD_AREA):
            continue
        k = abs(math.log(ua / a))
        if r not in donor or k < donor[r][0]:
            donor[r] = (k, gi)
        stack.append(by_id[r]["properties"]["NEXT_DOWN"])
        stack.extend(up[r])


def cls_tier(p):
    up = p["UPLAND_SKM"]
    return int(np.searchsorted(DIS_BREAKS, p["DIS_AV_CMS"], side="right") - 1), 0 if up >= 2000 else 1 if up >= 300 else 2


def coords(f, tier):
    dp = 4 if tier == 0 else 3
    return [[round(x, dp), round(y, dp)] for x, y in f["geometry"]["coordinates"]]


def step_of(p):
    # grouped in 15 % steps of mean flow, so widths change smoothly along a river (one median per class
    # made visible steps where neighbouring reaches fell in different groups)
    return int(math.floor(math.log(max(p["DIS_AV_CMS"], 0.1)) / math.log(1.15)))


def key_of(gi):
    return f"{gauges[gi]['src']}-{gauges[gi]['id']}"


static, pulse = {}, {}
fine = collections.defaultdict(lambda: ({}, {}))   # cell -> (static by class, pulse by donor and step)
for f in rv:
    p = f["properties"]
    c, t = cls_tier(p)
    gi = donor[p["HYRIV_ID"]][1] if p["HYRIV_ID"] in donor else None
    if t == 2:
        mid = f["geometry"]["coordinates"][len(f["geometry"]["coordinates"]) // 2]
        st, pu = fine[(math.floor(mid[0]), math.floor(mid[1]))]
        if gi is None:
            st.setdefault(c, []).append(coords(f, t))
        else:
            pu.setdefault((gi, step_of(p)), []).append((p["DIS_AV_CMS"], coords(f, t)))
    elif gi is None:
        static.setdefault((c, t), []).append(coords(f, t))
    else:
        pulse.setdefault((gi, step_of(p), t), []).append((p["DIS_AV_CMS"], coords(f, t)))


def pulse_feature(gi, t, items):
    return {"type": "Feature", "properties": {"g": key_of(gi), "tier": t, "dis": round(float(np.median([d for d, _ in items])), 2)},
            "geometry": {"type": "MultiLineString", "coordinates": [x for _, x in items]}}


def save(path, fs):
    json.dump({"type": "FeatureCollection", "features": fs}, open(path, "w"), separators=(",", ":"))


save(out / "rivers_static.json", [{"type": "Feature", "properties": {"cls": c, "tier": t}, "geometry": {"type": "MultiLineString", "coordinates": g}}
                                  for (c, t), g in sorted(static.items())])
save(out / "pulse.json", [pulse_feature(gi, t, items) for (gi, _, t), items in sorted(pulse.items())])
(out / "fine").mkdir(exist_ok=True)
for old in (out / "fine").glob("*.json"):
    old.unlink()
for (cx, cy), (st, pu) in sorted(fine.items()):
    save(out / "fine" / f"{cx}_{cy}.json",
         [{"type": "Feature", "properties": {"cls": c, "tier": 2}, "geometry": {"type": "MultiLineString", "coordinates": g}} for c, g in sorted(st.items())]
         + [pulse_feature(gi, 2, items) for (gi, _), items in sorted(pu.items())])
json.dump(sorted(fine), open(out / "fine" / "index.json", "w"), separators=(",", ":"))
print("pulse groups", len(pulse), "| fine cells", len(fine))

# The all-reach rivers.json that older builds wrote is replaced by rivers_static.json, pulse.json and fine/
(out / "rivers.json").unlink(missing_ok=True)

# Gauged rivers' labels: from the gauge's reach, up the larger branch and down the river, up to 30 km each way,
# while the reach drains within a factor of 2.5 of the gauge. One label per river name every 40 km or more;
# rivers the hand list already names are left to it.
HAND = {"Fraser", "Thompson", "Columbia", "Okanagan", "Kootenay", "Skagit", "Snake", "Yakima", "Similkameen",
        "Coquihalla", "Nicola", "Chilliwack", "Nooksack", "Kettle"}


def seg_km(c):
    c = np.asarray(c)
    return float(np.sum(np.hypot(np.diff(c[:, 0]) * 111.32 * math.cos(math.radians(c[0, 1])), np.diff(c[:, 1]) * 110.57)))


def trace_label(r0, a):
    upc, r, gone = [], r0, 0.0
    while gone < 30:
        ups = [u for u in up[r] if u in by_id and by_id[u]["properties"]["UPLAND_SKM"] >= a / 2.5]
        if not ups:
            break
        r = max(ups, key=lambda u: by_id[u]["properties"]["UPLAND_SKM"])
        c = by_id[r]["geometry"]["coordinates"]
        upc = c[:-1] + upc
        gone += seg_km(c)
    downc, r, gone = [], r0, 0.0
    while r in by_id and gone < 30 and by_id[r]["properties"]["UPLAND_SKM"] <= a * 2.5:
        c = by_id[r]["geometry"]["coordinates"]
        downc += c if not downc else c[1:]
        gone += seg_km(c)
        r = by_id[r]["properties"]["NEXT_DOWN"]
    return upc + downc


glabels, kept = [], collections.defaultdict(list)
for gi in sorted(snapped, key=lambda i: -gauges[i]["area"]):
    nm = names.get(key_of(gi))
    if not nm or nm.replace(" River", "") in HAND:
        continue
    line = trace_label(snapped[gi], gauges[gi]["area"])
    if len(line) < 2:
        continue
    mid = line[len(line) // 2]
    if any(math.hypot((mid[0] - m[0]) * 69, (mid[1] - m[1]) * 111) < 40 for m in kept[nm]):
        continue
    kept[nm].append(mid)
    a = gauges[gi]["area"]
    glabels.append({"type": "Feature", "properties": {"name": nm, "g": key_of(gi), "minK": 1.8 if a >= 2000 else 2.8 if a >= 300 else 4 if a >= 50 else 5.5},
                    "geometry": {"type": "LineString", "coordinates": [[round(x, 3), round(y, 3)] for x, y in line[::2] + line[-1:]]}})
save(out / "rivlabels_g.json", glabels)
print("gauged river labels", len(glabels))

# Report, including the check that HydroRIVERS mean flow differs from gauged mean flow (why the formula divides it out)
bias = sorted(g["maf"] / by_id[r]["properties"]["DIS_AV_CMS"] for gi, r in snapped.items()
              for g in [gauges[gi]] if by_id[r]["properties"]["DIS_AV_CMS"] > 0)
q = lambda p: bias[min(len(bias) - 1, int(p * len(bias)))]
print(dict(reasons), "| gauges with a reach", len(snapped), "of", len(gauges))
coarse = [f["properties"]["HYRIV_ID"] for f in rv if f["properties"]["UPLAND_SKM"] >= 300]
print(f"reaches of 300 km2 or more {len(coarse)}, with a donor {sum(r in donor for r in coarse)}; "
      f"10 to 300 km2 {len(rv) - len(coarse)}, with a donor {len(donor) - sum(r in donor for r in coarse)}; "
      f"donors on the 300+ network {len({donor[r][1] for r in coarse if r in donor})}")
print(f"reaches {len(rv)}; with a donor {len(donor)} ({100 * len(donor) / len(rv):.1f}%); in lakes {len(lake_reach)}; "
      f"donor gauges used {len({gi for _, gi in donor.values()})}")
print(f"gauged mean / HydroRIVERS mean on snapped reaches: n {len(bias)}, p10 {q(.1):.2f}, median {q(.5):.2f}, "
      f"p90 {q(.9):.2f}, range {bias[0]:.2f} to {bias[-1]:.2f}")
print("sizes KB: rivers_static", (out / "rivers_static.json").stat().st_size // 1024, "pulse", (out / "pulse.json").stat().st_size // 1024,
      "fine", sum(p.stat().st_size for p in (out / "fine").glob("*.json")) // 1024, "labels", (out / "rivlabels_g.json").stat().st_size // 1024)
