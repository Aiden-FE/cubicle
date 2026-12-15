"""Build the Cubicle design studio. Run with Blender in background mode.

Add `-- --backdrop` to regenerate the architecture-only WebGL fallback.
Add `-- --preview` to render the furnished room to tmp/studio-preview.png.
The authored axes are X across, Y up and Z toward the open side.
"""

import math
import random
import sys
from collections import defaultdict
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "renderer/public/office"
BACKDROP = "--backdrop" in sys.argv
PREVIEW = "--preview" in sys.argv
rng = random.Random(41)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
parts = defaultdict(list)
batch = "Floor"


def linear(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def material(name, hex_color, roughness=0.65, metallic=0, glow=0):
    color = tuple(linear(int(hex_color[i:i+2], 16) / 255) for i in (0, 2, 4))
    result = bpy.data.materials.new(name)
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    if glow:
        shader.inputs["Emission Color"].default_value = (*color, 1)
        shader.inputs["Emission Strength"].default_value = glow
    return result


chalk = material("Limewash", "eee7db")
travertine = material("Honed travertine", "cabead")
stone = material("Warm terrazzo", "ded9cd", 0.53)
teal = material("Petrol lacquer", "294447", 0.51)
ink = material("Graphite powder coat", "293135", 0.53)
metal = material("Satin aluminium", "9da8a7", 0.31, 0.36)
bronze = material("Satin bronze", "b48b58", 0.33, 0.44)
oak = material("White oak", "c6a579", 0.58)
veneer = material("Rift-cut oak", "ad895e", 0.63)
planks = [material(f"Oak plank {i}", color) for i, color in enumerate(
    ("c6aa86", "c9af8d", "c4a580", "ccaf8a", "c0a27f", "cbb18f"))]
carpet = [material(f"Felt tile {i}", color, 0.96) for i, color in enumerate(
    ("838e89", "8c9791", "89948e", "919a92"))]
fabric = material("Sea-glass upholstery", "587673", 0.94)
fabric_light = material("Eucalyptus wool", "82958a", 0.96)
linen = material("Oat upholstery", "d7c6ad", 0.94)
cognac = material("Cognac leather", "ab6445", 0.65)
ceramic = material("Ivory ceramic", "f6ecdc", 0.34)
paper = material("Paper", "ebe4d7", 0.89)
soil = material("Soil", "42362d", 0.95)
leaves = [material(f"Leaf {i}", color, 0.72) for i, color in enumerate(
    ("315e48", "427452", "5e895d", "7d9b69"))]
light = material("Opal diffuser", "ffe4af", 0.31, glow=1.6)
small_light = material("Appliance indicator", "bce5d7", 0.36, glow=0.8)
black = material("Display black glass", "090d10", 0.32)
water = material("Blue polycarbonate", "6cabb9", 0.24, 0.11)
water_top = material("Blue bottle ribs", "88c7cf", 0.25, 0.12)


def finish(mat, bevel=0, smoothed=False):
    obj = bpy.context.object
    obj.data.materials.append(mat)
    parts[batch].append(obj)
    if smoothed:
        for poly in obj.data.polygons:
            poly.use_smooth = len(poly.vertices) == 4
    if bevel:
        mod = obj.modifiers.new("Rounded edges", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        mod.harden_normals = True
        normals = obj.modifiers.new("Weighted normals", "WEIGHTED_NORMAL")
        normals.keep_sharp = True
    return obj


def box(size, position, mat, bevel=0, yaw=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=position)
    obj = bpy.context.object
    for vertex in obj.data.vertices:
        for axis, length in enumerate(size):
            vertex.co[axis] *= length
    obj.rotation_euler.y = yaw
    return finish(mat, bevel)


def rod(start, end, radius, mat, radius_end=None, sides=14):
    start, end = Vector(start), Vector(end)
    delta = end - start
    bpy.ops.mesh.primitive_cone_add(vertices=sides, radius1=radius,
        radius2=radius if radius_end is None else radius_end,
        depth=delta.length, location=(start + end) / 2)
    bpy.context.object.rotation_euler = delta.to_track_quat("Z", "Y").to_euler()
    return finish(mat, smoothed=True)


def cylinder(x, y, z, radius, height, mat, radius_top=None):
    return rod((x, y-height/2, z), (x, y+height/2, z), radius, mat, radius_top, 24)


def ring(x, y, z, radius, tube, mat, vertical=False):
    bpy.ops.mesh.primitive_torus_add(major_segments=22, minor_segments=8,
        location=(x, y, z), rotation=(0 if vertical else math.pi/2, 0, 0),
        major_radius=radius, minor_radius=tube)
    return finish(mat, smoothed=True)


def plant(x, y, z, size, planter):
    cylinder(x, y + 0.24*size, z, 0.21*size, 0.48*size, planter, 0.27*size)
    cylinder(x, y + 0.48*size, z, 0.243*size, 0.014, soil)
    ring(x, y + 0.48*size, z, 0.251*size, 0.018*size, planter)
    for i in range(11):
        angle = i * 2.399 + x
        dx, dz = math.cos(angle), math.sin(angle)
        height = (0.65 + rng.random()*0.47)*size
        spread = (0.15 + rng.random()*0.25)*size
        end = (x + dx*spread, y + height, z + dz*spread)
        rod((x, y + 0.47*size, z), end, 0.011*size, leaves[0], sides=6)
        # A folded lanceolate leaf with a raised centre vein.
        vector = Vector((dx * 0.32, 0.24 + 0.1*(i % 3), dz * 0.32))*size
        lateral = Vector((-dz, 0, dx)) * size * 0.09
        origin = Vector(end)
        mid = origin + vector * 0.47
        coords = [origin, mid + lateral, origin + vector, mid - lateral, mid + Vector((0, 0.035*size, 0))]
        mesh = bpy.data.meshes.new("Folded leaf")
        mesh.from_pydata(coords, [], [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)])
        obj = bpy.data.objects.new("Leaf", mesh)
        scene.collection.objects.link(obj)
        bpy.context.view_layer.objects.active = obj
        finish(leaves[i % 4])


def mug(x, y, z, mat=ceramic, scale=1):
    cylinder(x, y + 0.037*scale, z, 0.045*scale, 0.074*scale, mat, 0.052*scale)
    cylinder(x, y + 0.073*scale, z, 0.042*scale, 0.006*scale, soil)
    ring(x, y + 0.075*scale, z, 0.048*scale, 0.004*scale, mat)
    ring(x + 0.055*scale, y + 0.044*scale, z, 0.022*scale, 0.006*scale, mat, vertical=True)


# The cutaway floor is a single slab with a dark reveal underneath.
box((10.55, 0.18, 6.50), (0, -0.21, 2.91), teal, 0.045)
box((10.66, 0.16, 6.57), (0, -0.091, 2.91), travertine, 0.025)
for row in range(24):
    z = -0.20 + row*0.269
    x = -5.28
    while x < 5.27:
        width = min(5.28 - x, rng.uniform(0.82, 2.10))
        if width < 0.05:
            break
        box((width - 0.003, 0.014, 0.265), (x + width/2, -0.007, z), rng.choice(planks))
        x += width

# Separate acoustic zones keep the walking aisles in exposed oak.
for row_z in (1.64, 3.53):
    for row in range(3):
        for col in range(10):
            box((0.815, 0.014, 0.489), (-3.69 + col*0.82, 0.006, row_z - 0.49 + row*0.49), rng.choice(carpet))

batch = "Architecture"
# Window wall: solid only at the columns, sill and technical services bay.
box((10.60, 0.29, 0.23), (0, 0.145, -0.10), travertine, 0.015)
box((10.61, 0.22, 0.25), (0, 3.54, -0.10), chalk, 0.018)
box((3.33, 3.37, 0.24), (3.65, 1.78, -0.10), chalk, 0.014)
box((0.26, 3.37, 0.24), (-5.14, 1.78, -0.10), chalk, 0.014)
box((0.21, 3.65, 1.21), (-5.19, 1.82, 0.33), chalk, 0.018)
box((0.17, 0.44, 5.13), (-5.20, 0.22, 3.53), travertine, 0.02)
box((0.13, 0.36, 3.25), (5.23, 0.18, 1.45), travertine, 0.02)
box((6.99, 0.08, 0.26), (-1.51, 0.35, -0.016), oak, 0.018)
for i in range(6):
    x = -5.02 + 1.394*i
    box((0.064, 3.14, 0.11), (x, 1.91, -0.04), ink, 0.007)
box((7.04, 0.065, 0.11), (-1.535, 2.67, -0.038), ink, 0.007)
# Ceiling beams and suspended linear lights mark the working area.
for x in (-4.74, 1.73):
    box((0.17, 0.17, 1.57), (x, 3.47, 0.72), oak, 0.012)
pendant_z = (1.12, 2.47) if not BACKDROP else (1.12,)
for z in pendant_z:
    for x in (-2.3, 2.3):
        box((2.10, 0.052, 0.092), (x, 2.94, z), ink, 0.012)
        box((2.04, 0.012, 0.055), (x, 2.912, z), light, 0.005)
        for dx in (-0.83, 0.83):
            rod((x + dx, 2.96, z), (x + dx, 3.52, z - 0.15), 0.007, ink, sides=8)

# Distant scenery belongs to the model and is clipped at the window frame.
batch = "Vista"
for row in range(24):
    t = row / 23
    color = "".join(f"{round(lo + (hi-lo)*t):02x}" for lo, hi in zip((232, 230, 213), (143, 183, 195)))
    sky = material(f"Sky band {row}", color, glow=0.52)
    box((7.01, 0.132, 0.02), (-1.52, 0.32 + (row + 0.5)*0.13, -0.205), sky)
haze = [material(f"City haze {i}", color, glow=0.22) for i, color in enumerate(
    ("acbac0", "b9c6c6", "a7b9be", "95a9b0", "c0cccb"))]
for i in range(25):
    x = -4.86 + 0.278*i
    width = rng.uniform(0.14, 0.32)
    height = rng.uniform(0.12, 0.82) + 0.27*(i in (6, 17, 18))
    box((width, height, 0.009), (x, 0.38 + height/2, -0.186 + (i % 2)*0.006), rng.choice(haze))
    if i % 3 == 1:
        box((width*0.43, 0.065, 0.009), (x, 0.406 + height, -0.18), haze[i % 5])

batch = "MaterialsLibrary"
# Built-in library against a fluted acoustic wall.
for i in range(29):
    box((0.047, 2.65, 0.045), (2.12 + i*0.103, 1.59, 0.044), veneer, 0.007)
box((2.66, 0.61, 0.47), (3.62, 0.34, 0.32), teal, 0.025)
box((2.77, 0.047, 0.51), (3.62, 0.663, 0.32), oak, 0.015)
for i in range(4):
    x = 2.63 + i*0.66
    box((0.635, 0.495, 0.028), (x, 0.365, 0.562), teal, 0.01)
    box((0.15, 0.014, 0.027), (x, 0.525, 0.586), bronze, 0.005)
for y in (1.24, 1.90, 2.57):
    box((2.61, 0.048, 0.39), (3.61, y, 0.25), teal, 0.012)
    box((2.49, 0.013, 0.021), (3.61, y-0.033, 0.36), light, 0.003)
    for i in range(10):
        if (i + round(y*10)) % 6 in (3, 4):
            continue
        x = 2.52 + 0.235*i
        height = rng.uniform(0.13, 0.28)
        shade = rng.choice((chalk, fabric, cognac, travertine, teal, linen))
        box((0.129, height, 0.22), (x, y + 0.024 + height/2, 0.25), shade, 0.005, 0.08*(i % 2))
        box((0.094, 0.012, 0.005), (x, y + height*0.69, 0.362), paper, 0.002)
plant(4.56, 0.68, 0.32, 0.43, ceramic)
plant(-4.65, 0, 0.58, 1.04, teal)

batch = "CoffeeBar"
# The bar's service side faces +X, toward the employee's stop at x=-3.42.
box((0.72, 0.84, 1.66), (-4.29, 0.45, 4.94), teal, 0.039)
box((0.8, 0.064, 1.74), (-4.29, 0.901, 4.94), stone, 0.027)
for i in range(19):
    box((0.022, 0.655, 0.045), (-3.918, 0.46, 4.18 + i*0.083), veneer, 0.007)
box((0.05, 0.045, 1.58), (-3.921, 0.83, 4.94), bronze, 0.012)
box((0.49, 0.43, 0.67), (-4.37, 1.16, 4.86), metal, 0.04)
box((0.075, 0.24, 0.62), (-4.10, 1.28, 4.86), teal, 0.023)
box((0.23, 0.04, 0.60), (-4.05, 0.975, 4.86), ink, 0.01)
for i in range(12):
    box((0.198, 0.008, 0.008), (-4.04, 0.998, 4.60 + i*0.046), metal)
for z in (4.73, 4.93):
    cylinder(-4.088, 1.149, z, 0.069, 0.075, metal)
    rod((-4.10, 1.15, z), (-3.95, 1.15, z), 0.014, ink)
    mug(-4.04, 1.00, z, ceramic, 0.68)
for z in (4.68, 4.74, 4.80):
    rod((-4.062, 1.32, z), (-4.051, 1.32, z), 0.014, small_light)
rod((-4.07, 1.21, 5.07), (-4.005, 1.05, 5.10), 0.014, bronze)
cylinder(-4.43, 1.031, 5.50, 0.091, 0.20, ink)
cylinder(-4.43, 1.218, 5.50, 0.105, 0.18, soil, 0.122)
cylinder(-4.43, 1.317, 5.50, 0.123, 0.021, metal)
for dx in (0, 0.12):
    mug(-4.4 + dx, 1.382, 4.82, ceramic, 0.83)
plant(-4.39, 0.93, 4.27, 0.39, cognac)

batch = "WaterStation"
x, z = -4.30, 2.14
box((0.56, 0.11, 0.48), (x, 0.057, z), teal, 0.019)
box((0.49, 1.04, 0.43), (x, 0.615, z), ceramic, 0.043)
box((0.37, 0.37, 0.025), (x, 0.83, z+0.221), ink, 0.025)
box((0.34, 0.035, 0.19), (x, 0.659, z+0.285), metal, 0.017)
for dx, mat in ((-0.088, cognac), (0.088, water_top)):
    box((0.055, 0.049, 0.083), (x+dx, 0.947, z+0.25), mat, 0.010)
    cylinder(x+dx, 0.907, z+0.28, 0.016, 0.064, metal)
cylinder(x, 1.14, z, 0.103, 0.078, ink)
cylinder(x, 1.22, z, 0.098, 0.117, water, 0.184)
cylinder(x, 1.45, z, 0.183, 0.375, water)
cylinder(x, 1.65, z, 0.182, 0.053, water, 0.155)
for y in (1.33, 1.43, 1.53, 1.63):
    ring(x, y, z, 0.18, 0.009, water_top)
mug(x+0.088, 0.68, z+0.27, ceramic, 0.66)

batch = "Lounge"
# Lounge furniture stays beyond the front aisle and leaves the coffee access open.
box((4.09, 0.019, 1.33), (2.82, 0.01, 5.38), linen, 0.034)
for z in (4.80, 4.84, 5.93, 5.97):
    box((3.93, 0.005, 0.009), (2.82, 0.022, z), cognac)
box((2.17, 0.19, 0.64), (3.39, 0.26, 5.65), teal, 0.07)
for dx in (-0.67, 0, 0.67):
    box((0.65, 0.166, 0.56), (3.39+dx, 0.415, 5.67), fabric_light, 0.076)
    box((0.65, 0.405, 0.16), (3.39+dx, 0.614, 5.94), fabric, 0.068)
for dx in (-1.04, 1.04):
    box((0.135, 0.31, 0.63), (3.39+dx, 0.452, 5.65), fabric, 0.06)
    for z in (5.43, 5.87):
        rod((3.39+dx, 0.008, z), (3.39+dx*0.95, 0.22, z), 0.024, ink)
box((0.32, 0.32, 0.17), (4.04, 0.60, 5.79), cognac, 0.062, -0.26).rotation_euler.z = 0.24
box((0.29, 0.29, 0.15), (2.61, 0.59, 5.80), linen, 0.057, 0.25).rotation_euler.z = -0.21
cylinder(1.58, 0.398, 5.36, 0.382, 0.061, oak)
cylinder(1.58, 0.203, 5.36, 0.081, 0.35, teal, 0.052)
cylinder(1.58, 0.036, 5.36, 0.234, 0.047, teal)
box((0.22, 0.025, 0.16), (1.54, 0.44, 5.42), cognac, 0.006, 0.34)
mug(1.72, 0.429, 5.31, ceramic, 0.8)
plant(4.81, 0, 4.79, 0.85, ceramic)


def workstation(index, x, z):
    global batch
    batch = f"Desk{index}_Furniture"
    # The clickable footprint and live screen plane match navigation/Office3D.
    box((1.55, 0.07, 0.85), (x, 0.74, z), oak, 0.024)
    box((1.51, 0.016, 0.014), (x, 0.733, z+0.421), veneer, 0.006)
    box((1.38, 0.075, 0.055), (x, 0.665, z-0.23), teal, 0.012)
    for dx in (-0.655, 0.655):
        for dz in (-0.31, 0.302):
            rod((x+dx*1.045, 0.025, z+dz*1.13), (x+dx, 0.706, z+dz), 0.020, ink, 0.028)
            cylinder(x+dx*1.045, 0.018, z+dz*1.13, 0.029, 0.024, teal)
        box((0.046, 0.035, 0.65), (x+dx, 0.62, z), ink, 0.01)
    # Slim monitor with lower speaker strip and aluminium arm.
    box((0.86, 0.505, 0.064), (x, 1.143, z-0.174), ink, 0.016)
    box((0.80, 0.452, 0.009), (x, 1.149, z-0.139), black, 0.012)
    box((0.797, 0.019, 0.009), (x, 0.907, z-0.136), metal, 0.004)
    box((0.24, 0.022, 0.19), (x, 0.788, z-0.21), metal, 0.01)
    rod((x, 0.80, z-0.23), (x, 1.115, z-0.224), 0.027, metal, 0.023)
    # Woven desk pad, low profile keyboard with individual caps, and mouse.
    box((0.89, 0.008, 0.298), (x+0.031, 0.781, z+0.187), teal, 0.022)
    box((0.512, 0.022, 0.158), (x-0.071, 0.799, z+0.143), ink, 0.013)
    for row in range(4):
        for col in range(13):
            if row == 3 and 4 <= col <= 8:
                continue
            mat = oak if (col == 0 and row in (0, 3)) else paper
            box((0.031, 0.010, 0.029), (x-0.293 + col*0.037, 0.812, z+0.089 + row*0.034), mat, 0.003)
    box((0.176, 0.010, 0.029), (x-0.071, 0.812, z+0.191), paper, 0.003)
    box((0.080, 0.037, 0.128), (x+0.355, 0.805, z+0.176), ceramic, 0.018)
    box((0.010, 0.008, 0.035), (x+0.355, 0.828, z+0.155), metal, 0.003)
    # Personal desk objects alternate in silhouette and colour.
    if index % 2:
        plant(x+0.619, 0.775, z-0.22, 0.32, fabric)
        box((0.193, 0.018, 0.236), (x-0.58, 0.789, z+0.02), cognac, 0.006, 0.20)
        box((0.175, 0.009, 0.215), (x-0.58, 0.787, z+0.023), paper, 0.004, 0.20)
    else:
        box((0.196, 0.014, 0.136), (x+0.59, 0.787, z-0.20), metal, 0.007, -0.18)
        box((0.176, 0.008, 0.112), (x+0.59, 0.799, z-0.20), ink, 0.006, -0.18)
    mug(x-0.582, 0.775, z-0.19, ceramic if index % 2 else fabric_light)
    # Lower ergonomic backs let the employees' shoulders read from the overview.
    upholstery = fabric if index < 5 else fabric_light
    box((0.489, 0.113, 0.43), (x, 0.524, z+0.62), upholstery, 0.05)
    box((0.457, 0.042, 0.406), (x, 0.465, z+0.62), ink, 0.017)
    back = box((0.459, 0.408, 0.091), (x, 0.804, z+0.806), ink, 0.045)
    back.rotation_euler.x = 0.10
    panel = box((0.397, 0.338, 0.063), (x, 0.806, z+0.810), upholstery, 0.031)
    panel.rotation_euler.x = 0.10
    for i in range(7):
        box((0.347, 0.008, 0.009), (x, 0.683+i*0.032, z+0.854+i*0.003), teal, 0.003)
    for dx in (-0.238, 0.238):
        rod((x+dx*0.90, 0.475, z+0.70), (x+dx, 0.688, z+0.67), 0.018, ink)
        box((0.054, 0.035, 0.212), (x+dx, 0.697, z+0.62), ink, 0.013)
    cylinder(x, 0.278, z+0.62, 0.033, 0.35, metal)
    cylinder(x, 0.194, z+0.62, 0.049, 0.16, ink)
    for i in range(5):
        angle = i*math.tau/5 + 0.16
        dx, dz = math.cos(angle), math.sin(angle)
        rod((x, 0.124, z+0.62), (x+dx*0.245, 0.054, z+0.62+dz*0.245), 0.027, ink, 0.016)
        wheel = (x+dx*0.246, 0.042, z+0.62+dz*0.246)
        rod((wheel[0]-dz*0.027, wheel[1], wheel[2]+dx*0.027),
            (wheel[0]+dz*0.027, wheel[1], wheel[2]-dx*0.027), 0.035, ink, sides=12)


if not BACKDROP:
    for row, z in enumerate((1.55, 3.45)):
        for col, x in enumerate((-3.45, -1.15, 1.15, 3.45)):
            workstation(row*4 + col + 1, x, z)


def merge_batches():
    # Bake modifiers and merge all the tiny parts into a material-batched mesh
    # per zone. A complete desk remains one independently hideable glTF node.
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for name, objects in parts.items():
        baked = []
        for obj in objects:
            mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph), depsgraph=depsgraph)
            mesh.transform(obj.matrix_world)
            baked.append(bpy.data.objects.new(name, mesh))
        bpy.ops.object.select_all(action="DESELECT")
        for obj in baked:
            scene.collection.objects.link(obj)
            obj.select_set(True)
        bpy.context.view_layer.objects.active = baked[0]
        bpy.ops.object.join()
        bpy.context.object.name = name
        for obj in objects:
            bpy.data.objects.remove(obj, do_unlink=True)


def render(path):
    world = bpy.data.worlds.new("Daylight")
    world.use_nodes = True
    world.node_tree.nodes.get("Background").inputs[0].default_value = (0.63, 0.68, 0.68, 1)
    world.node_tree.nodes.get("Background").inputs[1].default_value = 0.42
    scene.world = world
    batch_ground = material("Studio surround", "dcd8ce")
    box((200, 0.04, 200), (0, -0.337, 0), batch_ground)
    for pos, target, power, size in [((-5, 8, 0), (-1, 0, 3), 1900, 5), ((6, 5.5, 8), (0, 0, 1), 1150, 7)]:
        bpy.ops.object.light_add(type="AREA", location=pos)
        lamp = bpy.context.object
        lamp.data.energy = power
        lamp.data.shape = "DISK"
        lamp.data.size = size
        lamp.rotation_euler = (Vector(target) - lamp.location).to_track_quat("-Z", "Y").to_euler()
    target = Vector((0, 0.91, 2.65))
    bpy.ops.object.camera_add(location=target + 16.8*Vector((0.31, 0.54, 0.78)).normalized())
    camera = bpy.context.object
    forward = (target - camera.location).normalized()
    right = forward.cross(Vector((0, 1, 0))).normalized()
    up = right.cross(forward)
    camera.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()
    camera.data.sensor_fit = "VERTICAL"
    camera.data.angle_y = math.radians(34)
    scene.camera = camera
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 12
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1440
    scene.render.resolution_y = 990
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "AgX"
    path.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


merge_batches()
if BACKDROP:
    render(OUT / "backdrop.png")
else:
    bpy.ops.export_scene.gltf(filepath=str(OUT / "office.glb"), export_format="GLB", export_yup=False)
    if PREVIEW:
        render(ROOT / "tmp/studio-preview.png")
