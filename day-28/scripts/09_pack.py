"""Day 28, S4: pack every field the page samples into small gzip binaries plus one meta.json.

Days: 1 March to 4 April 2026 (35). Local day = 06 UTC to 06 UTC next day (Superior is UTC-5 in March).
- lake_<YYYYMMDD>.bin.gz  (one per day; GLSEA grid 201 x 571, row 0 = south) uint8 x 4 planes:
    ice %; crackle = net 3-day ice loss where no ice gain lies within ~10 km (0..100, points);
    shear = drift, min(loss nearby, gain nearby) (0..100); sst in units of 0.02 degC (0..5.1 degC).
- lake_static.bin.gz       uint8 x 2: depth (2 m units, 0..508 m), region label (0 = land).
- land.bin.gz              ERA5-Land 0.1 deg (56 x 106, row 0 = north), uint8 x 5 per day:
    SWE (2 mm units), 3-day SWE change (+128, 1 mm units), snow cover %, snowfall that day (0.5 mm w.e.), t2m (+40 degC, 0.5 units).
- sky.bin.gz               ERA5 0.25 deg (23 x 43, row 0 = north), uint8 x 5 per day:
    mean 10 m wind (0.1 m/s), max gust (0.2 m/s), precipitation (0.5 mm), snowfall (0.5 mm w.e.), mean wind direction (deg / 1.5, from).
- river.bin.gz             0.01 deg (510 x 1010, row 0 = north): dist (100 m), log upland, system (uint16 as 2 planes), km from the lake shore.
- meta.json                grids, scales, dates, regions, river systems and gauge series, sources and tags.

Usage: python3 -I 09_pack.py <datastore day28 dir> <sonification raw icecover dir> <out dir (site/day28/data)> <NCEI Superior bathymetry tif>
"""
import glob
import gzip
import json
import sys
from pathlib import Path

import netCDF4 as nc
import numpy as np
from scipy import ndimage

D, RAWI, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
OUT.mkdir(parents=True, exist_ok=True)
DER, EXT = D / "derived", D / "extract" / "era5"
DATES = [f"2026-03-{d:02d}" for d in range(1, 32)] + [f"2026-04-{d:02d}" for d in range(1, 5)]
u8 = lambda a: np.clip(np.round(np.nan_to_num(a)), 0, 255).astype("u1")  # noqa: E731


def write(name, arr):
    with gzip.open(OUT / name, "wb", compresslevel=9) as fh:
        fh.write(np.ascontiguousarray(arr).tobytes())
    return (OUT / name).stat().st_size


# ---------- lake
def season(var, path):
    f = nc.Dataset(path)
    t = f["time"]
    ds = [str(x)[:10] for x in nc.num2date(t[:], t.units)]
    return np.ma.filled(f[var][:].astype("f4"), np.nan), ds, np.asarray(f["latitude"][:]), np.asarray(f["longitude"][:])


ice, ds, lat, lon = season("ice_concentration", RAWI / "sup_ice_wy2526.nc")
sst, ds2, _, _ = season("sst", RAWI / "sup_sst_wy2526.nc")
assert ds == ds2
lake = np.isfinite(ice).all(axis=0)
foot = np.ones((7, 7), bool)  # 7 cells of 1.5 km: about 10 km across
lake_bytes = 0
for d in DATES:
    i = ds.index(d)
    loss = ice[i - 3] - ice[i]
    gain_near = ndimage.maximum_filter(np.where(lake, np.maximum(-loss, 0), 0), footprint=foot)
    loss_near = ndimage.maximum_filter(np.where(lake, np.maximum(loss, 0), 0), footprint=foot)
    crack = np.where(gain_near < 5, np.maximum(loss, 0), 0)
    shear = np.minimum(loss_near, gain_near)
    planes = np.stack([u8(ice[i]), u8(crack), u8(shear), u8(sst[i] / 0.02)])
    planes[:, ~lake] = 255
    lake_bytes += write(f"lake_{d.replace('-', '')}.bin.gz", planes)
reg = np.load(DER / "regions_eleven_b8.npz")
if len(sys.argv) < 5:
    sys.exit("give the NOAA NCEI Lake Superior 3-arc-second bathymetry GeoTIFF as the fourth argument")
with __import__("rasterio").open(sys.argv[4]) as r:
    from rasterio.enums import Resampling
    b = r.read(1, out_shape=(r.height // 17, r.width // 17), resampling=Resampling.average).astype("f4")
    b[b <= -9990] = np.nan
    tr = r.transform * r.transform.scale(r.width / b.shape[1], r.height / b.shape[0])
LON, LAT = np.meshgrid(lon, lat)
depth = b[((LAT - tr.f) / tr.e).astype(int).clip(0, b.shape[0] - 1), ((LON - tr.c) / tr.a).astype(int).clip(0, b.shape[1] - 1)]
depth = np.where(lake, np.nan_to_num(-depth, nan=5), np.nan)
st = np.stack([u8(depth / 2), reg["labels"].astype("u1")])
st[0, ~lake] = 255
write("lake_static.bin.gz", st)


# ---------- ERA5-Land and ERA5 (daily from 06 UTC to 06 UTC)
def stack(prefix, names):
    out = {}
    for n in names:
        parts = []
        for p in sorted(glob.glob(str(EXT / f"{prefix}_2026*" / "*.nc"))):
            f = nc.Dataset(p)
            if n in f.variables:
                t = f["valid_time"]
                parts.append((nc.num2date(t[:], t.units), np.ma.filled(f[n][:].astype("f4"), np.nan),
                              np.asarray(f["latitude"][:]), np.asarray(f["longitude"][:])))
        times = np.concatenate([np.array([str(x)[:13] for x in p[0]]) for p in parts])
        vals = np.concatenate([p[1] for p in parts])
        o = np.argsort(times)
        out[n] = (times[o], vals[o], parts[0][2], parts[0][3])
    return out


def at(series, stamp):
    t, v = series[0], series[1]
    k = np.nonzero(t == stamp)[0]
    assert len(k), f"missing {stamp}"
    return v[k[0]]


def next_day(d):
    import datetime as dt
    return (dt.date.fromisoformat(d) + dt.timedelta(days=1)).isoformat()


def prev_day(d, n=1):
    import datetime as dt
    return (dt.date.fromisoformat(d) - dt.timedelta(days=n)).isoformat()


L = stack("era5land", ["sd", "snowc", "sf", "t2m"])
land_planes = []
for d in DATES:
    swe = at(L["sd"], f"{d} 12") * 1000                      # m w.e. -> mm
    swe3 = at(L["sd"], f"{prev_day(d, 3)} 12") * 1000 if prev_day(d, 3) >= "2026-02-28" else swe
    # ERA5-Land accumulations run from 00 UTC: the 00 UTC value of day d+1 is day d's total (UTC day)
    sf = at(L["sf"], f"{next_day(d)} 00") * 1000 if next_day(d) <= "2026-04-05" else np.zeros_like(swe)
    t2 = np.nanmean([at(L["t2m"], f"{d} {h}") for h in ("06", "12", "18")], axis=0) - 273.15
    land_planes.append(np.stack([u8(swe / 2), u8(swe - swe3 + 128), u8(at(L["snowc"], f"{d} 12")), u8(sf / 0.5), u8((t2 + 40) / 0.5)]))
land = np.stack(land_planes)
write("land.bin.gz", land)
llat, llon = L["sd"][2], L["sd"][3]

S = stack("era5sl", ["u10", "v10", "i10fg", "tp", "sf"])
sky_planes = []
for d in DATES:
    hours = [f"{d} {h:02d}" for h in range(6, 24)] + [f"{next_day(d)} {h:02d}" for h in range(0, 6)]
    hours = [h for h in hours if h in set(S["u10"][0])]
    u = np.stack([at(S["u10"], h) for h in hours])
    v = np.stack([at(S["v10"], h) for h in hours])
    spd = np.hypot(u, v).mean(axis=0)
    gust = np.stack([at(S["i10fg"], h) for h in hours]).max(axis=0)
    tp = np.stack([at(S["tp"], h) for h in hours]).sum(axis=0) * 1000
    sfs = np.stack([at(S["sf"], h) for h in hours]).sum(axis=0) * 1000
    dirn = (np.degrees(np.arctan2(-u.mean(axis=0), -v.mean(axis=0))) + 360) % 360  # direction wind comes from
    sky_planes.append(np.stack([u8(spd / 0.1), u8(gust / 0.2), u8(tp / 0.5), u8(sfs / 0.5), u8(dirn / 1.5)]))
sky = np.stack(sky_planes)
write("sky.bin.gz", sky)
slat, slon = S["u10"][2], S["u10"][3]

# ---------- rivers
rf = np.load(DER / "river_field.npz")
sysv = rf["system"]
# distance from the lake shore on the river grid (km, 0..254), for the drone receding inland
import geopandas as gpd  # noqa: E402
import rasterio.features  # noqa: E402
from rasterio.transform import from_origin  # noqa: E402
lake_poly = gpd.read_file(DER / "superior_basin.gpkg", layer="lake").geometry.iloc[0]
rny, rnx = rf["dist_100m"].shape
rtr = from_origin(float(rf["west"]), float(rf["north"]), float(rf["res"]), float(rf["res"]))
lk = rasterio.features.rasterize([(lake_poly, 1)], out_shape=(rny, rnx), transform=rtr, fill=0, dtype="uint8").astype(bool)
shore_km = ndimage.distance_transform_edt(~lk, sampling=(float(rf["res"]) * 111.2, float(rf["res"]) * 111.2 * np.cos(np.radians(48.2))))
write("river.bin.gz", np.stack([rf["dist_100m"], rf["upland_log"], (sysv & 255).astype("u1"), (sysv >> 8).astype("u1"), u8(shore_km)]))
rs = json.load(open(DER / "river_systems.json"))

names = [str(x) for x in reg["names"]]
meta = dict(
    dates=DATES, open_day="2026-04-02",
    lake=dict(file="lake_{yyyymmdd}.bin.gz", static="lake_static.bin.gz", ny=int(lat.size), nx=int(lon.size),
              lat0=float(lat[0]), dlat=float(lat[1] - lat[0]), lon0=float(lon[0]), dlon=float(lon[1] - lon[0]), row0="south",
              planes=["ice_pct", "crackle_pts", "shear_pts", "sst_0.02C"], static_planes=["depth_2m", "region"], nodata=255),
    regions=names,
    land=dict(file="land.bin.gz", ny=int(llat.size), nx=int(llon.size), lat0=float(llat[0]), dlat=float(llat[1] - llat[0]),
              lon0=float(llon[0]), dlon=float(llon[1] - llon[0]), row0="north",
              planes=["swe_2mm", "swe_change3d_mm_plus128", "snow_cover_pct", "snowfall_0.5mm", "t2m_plus40_0.5C"]),
    sky=dict(file="sky.bin.gz", ny=int(slat.size), nx=int(slon.size), lat0=float(slat[0]), dlat=float(slat[1] - slat[0]),
             lon0=float(slon[0]), dlon=float(slon[1] - slon[0]), row0="north",
             planes=["wind_0.1ms", "gust_0.2ms", "precip_0.5mm", "snowfall_0.5mm", "dir_from_1.5deg"]),
    river=dict(file="river.bin.gz", ny=int(rf["dist_100m"].shape[0]), nx=int(rf["dist_100m"].shape[1]), west=float(rf["west"]),
               north=float(rf["north"]), res=float(rf["res"]), row0="north", planes=["dist_100m", "upland_log_30000", "system_lo", "system_hi", "shore_km"],
               upland_log_max_km2=30000, systems=rs),
    tags=dict(bed="D", ice="R", crackle="D", shear="D", water="R", snowpack="R", snowfall="R", river="R,D", wind="R", rain="R"),
)
json.dump(meta, open(OUT / "meta.json", "w"), separators=(",", ":"))
sizes = {p.name: p.stat().st_size for p in OUT.iterdir()}
print(f"lake days {lake_bytes/1e6:.2f} MB; total {sum(sizes.values())/1e6:.2f} MB; first paint (meta + statics + 2 Apr) "
      f"{(sizes['meta.json'] + sizes['lake_static.bin.gz'] + sizes['lake_20260402.bin.gz'] + sizes['land.bin.gz'] + sizes['sky.bin.gz'] + sizes['river.bin.gz'])/1e6:.2f} MB")
i2 = DATES.index("2026-04-02")
print(f"2 Apr: SWE basin max {int(land[i2,0].max())*2} mm, cells with SWE>0 {(land[i2,0]>0).sum()} of {land[i2,0].size}; "
      f"3-day SWE change range {int(land[i2,1].min())-128}..{int(land[i2,1].max())-128} mm; snowfall max {int(land[i2,3].max())*0.5} mm; "
      f"gust max {int(sky[i2,1].max())*0.2:.1f} m/s; precip max {int(sky[i2,2].max())*0.5} mm")
