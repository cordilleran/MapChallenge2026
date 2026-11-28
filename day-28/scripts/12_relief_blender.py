"""Day 28, S3: the Blender relief (replaces the numpy stand-in under the page's day overlays, D433).

One static plate of the land and the lake floor, no ice and no snow (the page draws those per day from the data).
Heights and unshaded colours come from 10_relief.py (DAY28_EXPORT: HEIGHTS.npz and HEIGHTS_albedo.png), so the picture sits on the page's grid pixel
for pixel: x proportional to longitude, y to latitude, W, S, E, N = -93.25, 45.70, -83.15, 50.80, 2400 x 1818.

What is what: heights R (Copernicus GLO-90, NOAA NCEI bathymetry), vertical exaggeration stated (land 6, lake 1.6,
in relief.json); colours S (the Superior piece's palette C); light S (a sun from the north-west, 315 deg, 35 deg up,
the cartographic convention, plus an even sky for fill). Cycles, orthographic camera straight down.

Run (one heavy job, capped):
  systemd-run --user --scope -p MemoryMax=12G /snap/bin/blender -b -P 12_relief_blender.py -- HEIGHTS.npz OUT.png [samples] [stride]
"""
import sys
from math import radians

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT = argv[0], argv[1]
ALBEDO = SRC.replace(".npz", "_albedo.png")   # written beside the heights by 10_relief.py
SAMPLES = int(argv[2]) if len(argv) > 2 else 64
STRIDE = int(argv[3]) if len(argv) > 3 else 1

d = np.load(SRC)
z_full, alb = d["z"], d["albedo"]
H, W = z_full.shape
px_m = float(d["px"])
z = z_full[::STRIDE, ::STRIDE]
h, w = z.shape
s = px_m * STRIDE / 1000.0                    # km per grid step (pixels taken as square: py/px = 0.993)

# ---- scene
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
sc.cycles.samples = SAMPLES
sc.cycles.use_denoising = True
sc.cycles.device = "CPU"
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = W, H, 100
sc.render.film_transparent = False
sc.render.use_compositing = False
sc.view_settings.view_transform = "Standard"
sc.view_settings.look = "None"
sc.render.image_settings.file_format = "PNG"
sc.render.image_settings.color_depth = "16"

# ---- the mesh: one vertex per grid cell centre, quads between
ys, xs = np.mgrid[0:h, 0:w]
X = (xs + 0.5) * s
Y = (h - ys - 0.5) * s                         # row 0 is north, at the top
Z = z / 1000.0
verts = np.stack([X, Y, Z], -1).reshape(-1, 3).astype(np.float32)
q = (ys[:-1, :-1] * w + xs[:-1, :-1]).ravel()
quads = np.stack([q, q + w, q + w + 1, q + 1], -1).astype(np.int32)   # counter-clockwise seen from above
me = bpy.data.meshes.new("relief")
me.vertices.add(len(verts))
me.vertices.foreach_set("co", verts.ravel())
me.loops.add(quads.size)
me.loops.foreach_set("vertex_index", quads.ravel())
me.polygons.add(len(quads))
me.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype=np.int32))
try:
    me.polygons.foreach_set("loop_total", np.full(len(quads), 4, np.int32))
except (AttributeError, TypeError, RuntimeError):
    pass   # Blender 4: loop_total is derived from loop_start
uv = me.uv_layers.new(name="uv")
U = ((xs + 0.5) / w).ravel()
V = ((h - ys - 0.5) / h).ravel()
uv.data.foreach_set("uv", np.stack([U, V], -1)[quads.ravel()].astype(np.float32).ravel())
me.update(calc_edges=True)
bad = me.validate(verbose=False)
print("mesh", len(me.vertices), "verts", len(me.polygons), "faces; validate changed:", bad)
me.polygons.foreach_set("use_smooth", np.ones(len(quads), bool))
ob = bpy.data.objects.new("relief", me)
sc.collection.objects.link(ob)

# ---- colour: the unshaded palette as an image texture (Blender images start at the bottom row)
# (a generated image filled with foreach_set renders black in Blender 5.3 Cycles, even packed: load a file instead)
img = bpy.data.images.load(ALBEDO)
img.colorspace_settings.name = "sRGB"
assert (img.size[0], img.size[1]) == (W, H), (img.size[:], W, H)
mat = bpy.data.materials.new("plate")
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes["Principled BSDF"]
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = img
tex.interpolation = "Linear"
nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
bsdf.inputs["Roughness"].default_value = 0.95
for k in ("Specular IOR Level", "Specular"):
    if k in bsdf.inputs:
        bsdf.inputs[k].default_value = 0.0
ob.data.materials.append(mat)

# ---- light: a north-west sun and an even sky
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 3.8
sun.data.angle = radians(1.5)
sun.rotation_euler = (radians(55), 0, radians(-135))   # 35 deg above the horizon; the light travels toward the south-east, so it comes from the north-west (315 deg)
sc.collection.objects.link(sun)
world = bpy.data.worlds.new("sky")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (1, 1, 1, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.15
sc.world = world

# ---- camera: orthographic, straight down, the frame exactly the grid
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.type = "ORTHO"
cam.data.ortho_scale = w * s
cam.data.sensor_fit = "HORIZONTAL"
cam.data.clip_end = 1000
cam.location = (w * s / 2, h * s / 2, 100)
sc.collection.objects.link(cam)
sc.camera = cam

sc.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print("rendered", OUT, W, H, "stride", STRIDE, "samples", SAMPLES)
