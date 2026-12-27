"""Renders src/assets/og-watch.webp, the exploded watch in the share image.

  solidcraft-cli run --in <Meridian One's mechanical/Meridian.step> --out <watch.glb> --quiet
  blender -b --factory-startup --python-exit-code 1 -P scripts/render-og-watch.py -- <watch.glb> <out.png>
  ffmpeg -i <out.png> -quality 90 src/assets/og-watch.webp

Set PREVIEW=1 for a quick look.
"""

import os
import sys
from math import cos, pi, radians, sin
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

watch, out = map(Path, sys.argv[sys.argv.index("--") + 1 :])
dial = Path(__file__).parent.parent / "src/assets/storm/watch-dial.webp"

# How far each layer sits along the watch's axis, in millimetres, and the names of its parts or assemblies.
LAYERS = {
    -150: ("Endless knit", "EMG", "REF"),
    -116: ("Back",),
    -90: ("neural", "Hirose_FH12-10S"),
    -66: ("Cell",),
    -42: ("mainboard", "Hirose_FH12-14S"),
    -13: (
        "Hull",
        "Shoulder",
        "Guard",
        "RF cover",
        "Run light guide",
        "Crown",
        "Privacy plug",
        "Camera guard",
        "Optical trim",
        "Window",
        "Pusher",
        "Plunger",
    ),
    12: ("TOH143XRT",),
    15: ("Bezel", "North mark", "Index bolt"),
}
TURN = 47
RISE = 17


def material(name, **inputs):
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    shader = made.node_tree.nodes["Principled BSDF"]
    for key, value in inputs.items():
        shader.inputs[key.replace("_", " ")].default_value = value
    return made


def layer_offset(obj):
    assembly = obj.parent.name if obj.parent else ""
    name = obj.name if assembly.startswith("Meridian") else assembly
    return next((offset for offset, names in LAYERS.items() if name.startswith(names)), None)


def area_light(at, energy, size, color):
    data = bpy.data.lights.new("light", "AREA")
    data.energy, data.size, data.color = energy, size, color
    obj = bpy.data.objects.new("light", data)
    obj.location = at
    obj.rotation_euler = (-Vector(at)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(watch))
bpy.context.view_layer.update()

# The watch's axis runs from the far left to the near right, with 12 o'clock up. One unit is 10 mm.
axis = Vector((sin(radians(TURN)), -cos(radians(TURN)), sin(radians(RISE)))).normalized()
across = Vector((0, 0, 1)).cross(axis).normalized()
facing = Matrix((across, axis.cross(across), axis)).transposed().to_4x4()
place = facing @ Matrix.Scale(100, 4)

for obj in [o for o in bpy.data.objects if o.type == "MESH"]:
    offset = layer_offset(obj)
    if offset is None or obj.name.startswith("Cover glass"):
        obj.hide_render = True
        continue
    world = Matrix.Translation(axis * offset / 10) @ place @ obj.matrix_world
    obj.parent = None
    obj.matrix_world = world
    obj.data.shade_smooth()
    obj.data.set_sharp_from_angle(angle=radians(30))

for name in ("Hull", "Shoulder", "Bezel", "Back", "Guard"):
    for made in bpy.data.materials:
        if made.name.startswith(name):
            shader = made.node_tree.nodes["Principled BSDF"].inputs
            shader["Metallic"].default_value, shader["Roughness"].default_value = 0.75, 0.32

mesh = bpy.data.meshes.new("dial")
ring = [(cos(i * pi / 96), sin(i * pi / 96)) for i in range(192)]
mesh.from_pydata([(x * 1.84, y * 1.84, 0) for x, y in ring], [], [range(192)])
uvs = mesh.uv_layers.new()
for corner in mesh.loops:
    x, y = ring[corner.vertex_index]
    uvs.data[corner.index].uv = (x / 2 + 0.5, y / 2 + 0.5)
screen = material("dial", Roughness=0.5, Specular_IOR_Level=0.1, Emission_Strength=0.2)
nodes, links = screen.node_tree.nodes, screen.node_tree.links
texture = nodes.new("ShaderNodeTexImage")
texture.image = bpy.data.images.load(str(dial))
for name in ("Base Color", "Emission Color"):
    links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs[name])
mesh.materials.append(screen)
face = bpy.data.objects.new("dial", mesh)
face.matrix_world = Matrix.Translation(axis * (1.2 + 1.46)) @ facing
bpy.context.collection.objects.link(face)

scene = bpy.context.scene
world = scene.world = bpy.data.worlds.new("sky")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.6, 0.8, 1, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
area_light((-6, -14, 14), 2600, 8, (1, 0.96, 0.9))
area_light((14, -4, 4), 900, 6, (1, 1, 1))
area_light((-8, 12, 8), 2200, 8, (0.8, 0.9, 1))

camera = bpy.data.cameras.new("camera")
camera.sensor_width = 36
camera.lens = 42
camera.shift_x, camera.shift_y = -0.262, 0.062
eye = bpy.data.objects.new("camera", camera)
target = axis * 2
eye.location = target + Vector((0, -15, 1.5))
eye.rotation_euler = (target - eye.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(eye)
scene.camera = eye

preview = "PREVIEW" in os.environ
scene.render.engine = "CYCLES"
scene.cycles.samples = 16 if preview else 256
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x, scene.render.resolution_y = 2400, 1260
scene.render.resolution_percentage = 50 if preview else 100
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = str(out)
bpy.ops.render.render(write_still=True)
