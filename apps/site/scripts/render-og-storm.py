"""Renders src/assets/og-storm.webp, the finished products and storm in the share image.

  bunx @gltf-transform/cli@4.5.1 dequantize src/assets/storm/parts.glb <parts.glb>
  blender -b --factory-startup --python-exit-code 1 -P scripts/render-og-storm.py -- <parts.glb> <out.png>
  ffmpeg -i <out.png> -quality 90 src/assets/og-storm.webp

Set PREVIEW=1 for a quick look.
"""

import os
import sys
from math import cos, pi, radians, sin
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

parts, out = map(Path, sys.argv[sys.argv.index("--") + 1 :])
assets = Path(__file__).parent.parent / "src/assets/storm"

VIEW_HEIGHT = 7.05
CENTER_X = 0.69
FUNNEL_FOOT = 2.8
FUNNEL_HEIGHT = 3.3
RIBBONS = 18
SHADOW = (0.09, 0.275, 0.42)
SHADOW_OPACITY = 0.7

# Each product's place, scale, and turn about the vertical axis, then its lean towards the camera.
PRODUCTS = {
    "arm": ((0.3, 0.9, 0), 1, 10, 0),
    "robot": ((-1.5, -0.4, 0.07), 0.92, 28, 0),
    "watch": ((1.7, -1.5, 1.32), 0.9, -22, 46),
}

# Each loose part's angle and height in the funnel, its size, and its rotation.
LOOSE = {
    "watch_2_neural": (300, 0.13, 0.6, (66, -14, 24)),
    "watch_4_mainboard": (225, 0.27, 0.8, (72, -18, 12)),
    "robot_1_urc": (300, 0.36, 1.2, (62, -14, 18)),
    "robot_0_motor0": (345, 0.4, 0.75, (50, 30, 65)),
    "robot_0_wheel1": (247, 0.5, 1.1, (70, 10, 30)),
    "robot_0_wheel2": (335, 0.62, 1, (80, -25, -35)),
    "arm_4_servo": (195, 0.56, 0.6, (30, 40, 20)),
    "board_part0": (280, 0.74, 0.85, (65, 25, -20)),
    "robot_2_battery": (210, 0.8, 1, (35, 20, 40)),
    "robot_2_switch": (312, 0.88, 0.7, (20, 20, 60)),
    "robot_0_wheel3": (100, 0.78, 0.85, (60, 30, 80)),
    "arm_7_tool": (352, 0.88, 0.9, (40, 35, 10)),
    "robot_0_motor3": (240, 0.9, 0.6, (30, -40, 100)),
}


def material(name, **inputs):
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    shader = made.node_tree.nodes["Principled BSDF"]
    for key, value in inputs.items():
        shader.inputs[key.replace("_", " ")].default_value = value
    return made


def printed(name, image):
    made = material(name, Roughness=0.4)
    nodes, links = made.node_tree.nodes, made.node_tree.links
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.load(str(assets / image))
    links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
    return made


def sheet(image, outline, at, parent):
    """A flat picture facing up, such as a board's surface or the watch's dial."""
    width = max(x for x, _ in outline) - min(x for x, _ in outline)
    depth = max(y for _, y in outline) - min(y for _, y in outline)
    mesh = bpy.data.meshes.new(image)
    mesh.from_pydata([(x, y, 0) for x, y in outline], [], [range(len(outline))])
    uvs = mesh.uv_layers.new()
    for corner in mesh.loops:
        x, y = outline[corner.vertex_index]
        uvs.data[corner.index].uv = (x / width + 0.5, y / depth + 0.5)
    mesh.materials.append(printed(image, image))
    obj = bpy.data.objects.new(image, mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = at
    return obj


def funnel(angle, height, around=0):
    radius = around + 0.35 + 2.7 * height**1.15
    return Vector((cos(angle) * radius, sin(angle) * radius, FUNNEL_FOOT + FUNNEL_HEIGHT * height))


def ribbon(index, wind):
    height = index / RIBBONS
    start, sweep = index * 2.4, 1.9 + 1.5 * ((index * 0.618) % 1)
    half = 0.022 + 0.032 * height
    steps = 96
    vertices, faces = [], []
    for i in range(steps + 1):
        along = i / steps
        point = funnel(start + sweep * along, height + 0.06 * along, around=0.42)
        rise = Vector((0, 0, half * sin(pi * along) ** 0.7))
        vertices += [point - rise, point + rise]
        if i < steps:
            faces.append((2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2))
    mesh = bpy.data.meshes.new("ribbon")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(wind)
    obj = bpy.data.objects.new("ribbon", mesh)
    obj.visible_shadow = False
    bpy.context.collection.objects.link(obj)


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(parts))
pieces = {obj.name: obj for obj in bpy.data.objects if obj.type == "MESH"}

display = pieces["watch_6_display"]
face = [(0.66 * cos(i * pi / 48), 0.66 * sin(i * pi / 48)) for i in range(96)]
sheet("watch-dial.webp", face, (0, 0, max(c[2] for c in display.bound_box) + 0.004), display)

for name, (angle, height, size, turn) in LOOSE.items():
    loose = pieces[name].copy()
    bpy.context.collection.objects.link(loose)
    if name == "robot_1_urc":
        edge = [(-0.55, -0.45), (0.55, -0.45), (0.55, 0.45), (-0.55, 0.45)]
        sheet("controller-top.webp", edge, Vector((-0.15, 0, 0.496)) - pieces[name].location, loose)
    loose.location = funnel(radians(angle), height)
    loose.rotation_mode = "XYZ"
    loose.rotation_euler = Euler(map(radians, turn))
    loose.scale = [size / max(loose.dimensions) * s for s in loose.scale]

for product, (at, scale, turn, lean) in PRODUCTS.items():
    place = (
        Matrix.Translation(at)
        @ Matrix.Rotation(radians(lean), 4, "X")
        @ Matrix.Rotation(radians(turn), 4, "Z")
        @ Matrix.Scale(scale, 4)
    )
    for name, obj in pieces.items():
        if name.startswith(f"{product}_"):
            obj.matrix_world = place @ obj.matrix_world

for name, obj in pieces.items():
    if name.startswith("board_"):
        obj.hide_render = True

wind = material("wind", Base_Color=(1, 1, 1, 1), Emission_Color=(1, 1, 1, 1), Emission_Strength=0.75)
for index in range(RIBBONS):
    ribbon(index, wind)

bpy.ops.mesh.primitive_plane_add(size=60)
ground = bpy.context.object
ground.is_shadow_catcher = True

scene = bpy.context.scene
world = scene.world = bpy.data.worlds.new("sky")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.72, 0.86, 1, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.75


def light(kind, at, energy, size, color):
    data = bpy.data.lights.new(kind, kind)
    data.energy, data.color = energy, color
    if kind == "SUN":
        data.angle = size
    else:
        data.size = size
    obj = bpy.data.objects.new(kind, data)
    obj.location = at
    obj.rotation_euler = (Vector((0, 0, 1.5)) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(obj)


light("SUN", (-4, -5, 8), 2.7, 0.12, (1, 0.95, 0.86))
light("AREA", (6, 3, 6), 420, 4, (1, 1, 1))

camera = bpy.data.cameras.new("camera")
camera.sensor_fit = "VERTICAL"
camera.sensor_height = 24
distance = 16
camera.lens = 24 * distance / VIEW_HEIGHT
camera.shift_x = -(CENTER_X - 0.5) * 1200 / 630
eye = bpy.data.objects.new("camera", camera)
target = Vector((0, 0, 2.8))
eye.location = target + Vector((0, -cos(radians(18)), sin(radians(18)))) * distance
eye.rotation_euler = (target - eye.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(eye)
scene.camera = eye

scene.render.engine = "CYCLES"
preview = "PREVIEW" in os.environ
scene.cycles.samples = 12 if preview else 128
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x, scene.render.resolution_y = 2400, 1260
scene.render.resolution_percentage = 50 if preview else 100
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = str(out)


def render():
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(str(out), check_existing=False)
    pixels = np.empty(len(image.pixels), np.float32)
    image.pixels.foreach_get(pixels)
    return image, pixels.reshape(-1, 4)


# The shadows render alone, so they can be the sky's blue instead of black.
ground.hide_render = True
image, front = render()
ground.hide_render = False
for obj in bpy.data.objects:
    obj.visible_camera = obj == ground
_, shadows = render()

alpha = front[:, 3:]
shade = np.clip(shadows[:, 3:] - 0.12, 0, 1) * SHADOW_OPACITY * (1 - alpha)
total = alpha + shade
front[:, :3] = (front[:, :3] * alpha + np.array(SHADOW) * shade) / np.maximum(total, 1e-6)
front[:, 3:] = total
image.pixels.foreach_set(front.ravel())
image.save()
