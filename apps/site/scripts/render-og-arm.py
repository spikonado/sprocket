"""Renders src/assets/og-arm.webp, the share image's robot arm building the Sprocket name.

  uvx --from fonttools python -c "from fontTools.ttLib import TTFont; f = TTFont('<geist-serif.woff>'); f.flavor = None; f.save('<font.ttf>')"
  blender -b --factory-startup --python-exit-code 1 -P scripts/render-og-arm.py -- <arm preview.glb> <font.ttf> <out.png>
  ffmpeg -i <out.png> -quality 92 src/assets/og-arm.webp

Set PREVIEW=1 for a quick look.
"""

import os
import sys
from math import cos, radians, sin
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

arm, font, out = map(Path, sys.argv[sys.argv.index("--") + 1 :])

# One unit is 100 mm of the arm.
TYPE_SIZE = 2.25
TYPE_DEPTH = 0.36
SKY = (0.19, 0.42, 0.64, 1)
INK = (0.006, 0.02, 0.045, 1)
ORANGE = (1, 0.13, 0.02, 1)
GRIP = Vector((0.42, 0, 1.3))
ARM_TURN = 30
LETTER_LEAN = -14


def material(name, color, roughness):
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    shader = made.node_tree.nodes["Principled BSDF"].inputs
    shader["Base Color"].default_value = color
    shader["Roughness"].default_value = roughness
    shader["Specular IOR Level"].default_value = 0.25
    return made


def bounds(obj):
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    return [Vector(f(c[i] for c in corners) for i in range(3)) for f in (min, max)]


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

curve = bpy.data.curves.new("name", "FONT")
curve.body = "Sprocket"
curve.font = bpy.data.fonts.load(str(font))
curve.size = TYPE_SIZE
curve.space_character = 0.98
curve.extrude = TYPE_DEPTH / 2 - 0.012
curve.bevel_depth = 0.012
curve.bevel_resolution = 4
curve.resolution_u = 32
name = bpy.data.objects.new("name", curve)
name.rotation_euler.x = radians(90)
scene.collection.objects.link(name)
name.select_set(True)
bpy.context.view_layer.objects.active = name
bpy.ops.object.convert(target="MESH")
bpy.ops.object.transform_apply()
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.remove_doubles(threshold=0.0001)
bpy.ops.mesh.separate(type="LOOSE")
bpy.ops.object.mode_set(mode="OBJECT")
letters = sorted(bpy.context.selected_objects, key=lambda o: bounds(o)[0].x)
assert len(letters) == 8, len(letters)
middle = (bounds(letters[0])[0].x + bounds(letters[-1])[1].x) / 2
ink, orange = material("ink", INK, 0.6), material("orange", ORANGE, 0.4)
for letter in letters:
    letter.location.x -= middle
    letter.data.materials.clear()
    letter.data.materials.append(ink)
bpy.context.view_layer.update()
placed = letters[3]
placed.data.materials[0] = orange

low, high = bounds(placed)
center = (low + high) / 2
half = (high - low) / 2
turned = Matrix.Rotation(radians(ARM_TURN), 4, "Z")
rim = Matrix.Rotation(radians(LETTER_LEAN), 4, "Y") @ Vector((0, 0, half.z * 0.9))
hold = Vector((center.x, 0, GRIP.z))
placed.matrix_world = (
    Matrix.Translation(hold)
    @ turned
    @ Matrix.Translation(-rim)
    @ Matrix.Rotation(radians(LETTER_LEAN), 4, "Y")
    @ Matrix.Translation(-center)
    @ placed.matrix_world
)

bpy.ops.import_scene.gltf(filepath=str(arm))
bpy.context.view_layer.update()
# The arm reaches to the left, from behind the name.
reach = (
    Matrix.Translation(hold)
    @ turned
    @ Matrix.Scale(-1, 4, (1, 0, 0))
    @ Matrix.Translation(-GRIP)
    @ Matrix.Translation((0, 0, 2.8))
    @ Matrix.Scale(10, 4)
)
for obj in [o for o in bpy.data.objects if o.type == "MESH" and o not in letters]:
    world = reach @ obj.matrix_world
    obj.parent = None
    obj.matrix_world = world
    obj.data.shade_smooth()
    obj.data.set_sharp_from_angle(angle=radians(30))

# The name stands on the edge of a ledge, so the p's tail can hang down its front. The back curves up into a sky.
edge = [(0.05 * sin(a), 0.05 * cos(a) - 0.05) for a in (radians(i * 9) for i in range(11))]
curve_up = [(9 + 8 * sin(a), 8 - 8 * cos(a)) for a in (radians(i * 3) for i in range(31))]
profile = [(0, -8), *((0.05 - y, z) for y, z in reversed(edge)), *curve_up, (17, 40)]
mesh = bpy.data.meshes.new("ledge")
mesh.from_pydata(
    [(x, y, z) for y, z in profile for x in (-40, 40)],
    [],
    [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(len(profile) - 1)],
)
mesh.materials.append(material("ledge", SKY, 0.9))
mesh.shade_smooth()
mesh.set_sharp_from_angle(angle=radians(30))
scene.collection.objects.link(bpy.data.objects.new("ledge", mesh))

world = scene.world = bpy.data.worlds.new("sky")
world.use_nodes = True
background = world.node_tree.nodes["Background"].inputs
background["Color"].default_value = (0.75, 0.87, 1, 1)
background["Strength"].default_value = 0.6

sun = bpy.data.lights.new("sun", "SUN")
sun.energy, sun.angle, sun.color = 3.2, 0.04, (1, 0.95, 0.87)
light = bpy.data.objects.new("sun", sun)
light.rotation_euler = Vector((0.62, 0.62, -0.75)).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(light)

camera = bpy.data.cameras.new("camera")
camera.lens = 70
eye = bpy.data.objects.new("camera", camera)
target = Vector((0.1, 0, 1.06))
eye.location = Vector((0.1, -16.4, 2.9))
eye.rotation_euler = (target - eye.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(eye)
scene.camera = eye

preview = "PREVIEW" in os.environ
scene.render.engine = "CYCLES"
scene.cycles.samples = 24 if preview else 256
scene.cycles.use_denoising = True
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x, scene.render.resolution_y = 2400, 1260
scene.render.resolution_percentage = 50 if preview else 100
scene.render.filepath = str(out)
bpy.ops.render.render(write_still=True)
