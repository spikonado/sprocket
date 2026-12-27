"""Builds src/assets/storm/parts.glb, the 3D parts of the home page hero.

First run the "Renders and simulation meshes" steps of github.com/spikonado/variobot's cad/README.md
up to `stack.py --hardware`. Then, with PCBBench's rp2350-devboard, the robot arm's cad/preview.glb and
Meridian One's mechanical/Meridian.step:
  kicad-cli pcb export glb -f --subst-models --no-dnp -o <devboard.glb> <rp2350-devboard.kicad_pcb>
  solidcraft-cli run --in <Meridian.step> --out <watch.glb> --quiet
  blender -b --factory-startup --python-exit-code 1 -P scripts/build-storm-parts.py -- \
    <variobot checkout> <devboard.glb> <arm preview.glb> <watch.glb> src/assets/storm/parts.glb

Nodes are named robot_<layer>_<part>, arm_<joints before it>_<part>, watch_<layer>_<part> or
board_<part>, and each translation is the part's place in the finished product. The page adds the
textured board substrates and watch dial.
"""

import subprocess
import sys
import tempfile
from math import copysign, radians
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

variobot, devboard, arm, watch, out = map(Path, sys.argv[sys.argv.index("--") + 1 :])
sys.path.insert(0, str(variobot / "cad"))
import views  # noqa: E402

# Everything else, such as the clamp and adapter screws, is hidden once the robot is together.
ROBOT_PARTS = {
    "robot_0_shell": ("0_mobility", "0_Standoffs"),
    "robot_1_shell": ("1_controller", "1_Standoffs", "1_imu"),
    "robot_1_urc": ("1_BoardScrews",),
    "robot_2_shell": ("2_power", "2_Standoffs"),
    "robot_2_battery": ("2_Battery", "2_Strap", "2_Loop"),
    "robot_2_switch": ("2_Switch",),
    "robot_3_shell": ("3_top_deck", "3_DeckScrews", "3_Standoffs"),
    "robot_3_lidar": ("3_Lidar", "3_Feet"),
    "robot_4_shell": ("4_roof", "4_RoofScrews"),
}
DEVBOARD_ORIGIN = (-114, 89.25, 0)
DEVBOARD_SCALE = 2.6
DEVBOARD_LARGE_PARTS = 13
ARM_FOOT = (140, 0, 280)
ARM_LINKS = {
    "Pedestal": 0,
    "Base skirt": 0,
    "Pan cradle": 1,
    "Lift link": 2,
    "Roll link": 3,
    "Forearm": 4,
    "J5 shoe": 4,
    "J5-6 elbow": 5,
    "J6-7 camera carrier": 6,
}
WATCH_SCALE = 3.6
WATCH_PARTS = {
    "watch_0_band": ("Endless knit", "EMG", "REF"),
    "watch_1_back": ("Back",),
    "watch_3_cell": ("Cell tray",),
    "watch_5_case": ("Hull", "Shoulder", "Guard", "RF cover", "Run light guide"),
    "watch_5_crown": ("Crown", "Privacy plug", "Camera guard", "Optical trim", "Window"),
    "watch_5_pusher": ("Pusher", "Plunger"),
    "watch_7_bezel": ("Bezel", "North mark", "Index bolt"),
}
WATCH_ASSEMBLIES = {
    "watch_2_neural": ("neural", "Hirose_FH12-10S"),
    "watch_3_cell": ("Cell",),
    "watch_4_mainboard": ("mainboard", "Hirose_FH12-14S", "Camera"),
    "watch_6_display": ("TOH143XRT",),
}


def meshes():
    return [o for o in bpy.data.objects if o.type == "MESH"]


def center(obj):
    return obj.matrix_world @ (sum((Vector(c) for c in obj.bound_box), Vector()) / 8)


def finish(name, objects, scale=1.0):
    """Join objects given in millimetres into one node, centered on its own bounds."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.data = obj.data.copy()
        obj.data.transform(obj.matrix_world)
        obj.matrix_world = Matrix.Identity(4)
        for slot in obj.material_slots:
            slot.material = bpy.data.materials[slot.material.name.split(".")[0]]
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = obj.data.name = name
    obj.data.transform(Matrix.Scale(scale / 100, 4))
    middle = sum((Vector(c) for c in obj.bound_box), Vector()) / 8
    obj.data.transform(Matrix.Translation(-middle))
    obj.location = middle
    return obj


def load(path, offset=(0, 0, 0)):
    """Import a GLB's meshes in millimetres, each with the name of the assembly it came from."""
    before, other_materials = set(bpy.data.objects), set(bpy.data.materials)
    bpy.ops.import_scene.gltf(filepath=str(path))
    bpy.context.view_layer.update()
    for i, material in enumerate(set(bpy.data.materials) - other_materials):
        material.name = f"{len(other_materials)} {i}"
    found = []
    for obj in [o for o in meshes() if o not in before]:
        found.append((obj, obj.parent.name if obj.parent else ""))
        world = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = Matrix.Translation(offset) @ Matrix.Scale(1000, 4) @ world
    bpy.context.view_layer.update()
    return found


def is_substrate(obj):
    """The laminate, copper, mask and silkscreen span the board, and the page draws them as a texture."""
    return obj.dimensions.z < 2 and max(obj.dimensions) > 45


def arm_part(name):
    """The number of joints that move an arm part, and the group it flies with."""
    if name.startswith(("ELP", "UVC")):
        return 6, "camera"
    for side in ("Left", "Right"):
        if name in {f"{side} {part}" for part in ("jaw", "yoke", "bearing keeper", "Lower LM6UU", "Upper LM6UU")}:
            return 7, side.lower()
    if name in ARM_LINKS:
        return ARM_LINKS[name], "shell"
    if name[0] == "J" and name[1].isdigit():
        joint = int(name[1])
        if name[3:].startswith("STS3215"):
            return joint - 1, "servo"
        return (joint if name[3:].startswith(("drive horn", "M3x6", "hub")) else joint - 1), "shell"
    return 7, "tool"


def watch_part(obj, assembly):
    """The node a watch part belongs to, or None when the finished watch hides it."""
    # The shield can covers the rest of the ESP32, and the page's dial covers the glass.
    if obj.name.startswith("ESP32") and "ShieldBox" not in obj.name and "uid" not in obj.name:
        return None
    if any(slot.material.surface_render_method == "BLENDED" for slot in obj.material_slots if slot.material):
        return None
    if assembly.startswith("Meridian"):
        groups, name = WATCH_PARTS, obj.name
    else:
        groups, name = WATCH_ASSEMBLIES, assembly
    return next((node for node, prefixes in groups.items() if name.startswith(prefixes)), None)


bpy.ops.wm.read_factory_settings(use_empty=True)
views.load("assembled", False)
bpy.context.view_layer.update()
loaded = meshes()
parts = {name: [o for o in loaded if o.name.startswith(p)] for name, p in ROBOT_PARTS.items()}
parts["robot_1_urc"] += [o for o in loaded if not o.name[0].isdigit() and not is_substrate(o)]

for i, hub in enumerate(o for o in loaded if o.name.startswith("0_Hub")):
    corner = hub.name.removeprefix("0_Hub")
    parts[f"robot_0_wheel{i}"] = [
        o for o in loaded if o.name in (hub.name, f"0_Roller{corner}", f"0_Axles{corner}")
    ]
    at = center(hub)
    parts[f"robot_0_motor{i}"] = [
        o
        for o in loaded
        if o.name.startswith(("0_N20", "0_n20", "0_wheel_coupling"))
        and center(o).x * at.x > 0
        and center(o).y * at.y > 0
    ]

if missing := [name for name, objects in parts.items() if not objects]:
    raise SystemExit(f"No geometry for {missing}")
done = {finish(name, objects) for name, objects in parts.items()}
for obj in [o for o in meshes() if o not in done]:
    bpy.data.objects.remove(obj)

# The drive's corners mirror each other, so they share one wheel mesh and one motor mesh.
for kind in ("wheel", "motor"):
    first, *others = (bpy.data.objects[f"robot_0_{kind}{i}"] for i in range(4))
    for obj in others:
        obj.data = first.data
        obj.scale = [copysign(1, a * b) for a, b in zip(obj.location, first.location)]

bpy.data.materials["d0141e"].node_tree.nodes["Principled BSDF"].inputs[
    "Transmission Weight"
].default_value = 0
for material in bpy.data.materials:
    material.name = f"robot {material.name}"

board = [obj for obj, _ in load(devboard, DEVBOARD_ORIGIN)]
board.sort(key=lambda o: o.dimensions.x * o.dimensions.y, reverse=True)
substrate, *board = board
bpy.data.objects.remove(substrate)
for i, obj in enumerate(board[:DEVBOARD_LARGE_PARTS]):
    finish(f"board_part{i}", [obj], DEVBOARD_SCALE)
finish("board_passives", board[DEVBOARD_LARGE_PARTS:], DEVBOARD_SCALE)

links = {}
for obj, _ in load(arm, ARM_FOOT):
    link, group = arm_part(obj.name)
    links.setdefault(f"arm_{link}_{group}", []).append(obj)
for name, objects in links.items():
    finish(name, objects)

layers = {}
for obj, assembly in load(watch):
    if name := watch_part(obj, assembly):
        layers.setdefault(name, []).append(obj)
    else:
        bpy.data.objects.remove(obj)
for name, objects in layers.items():
    finish(name, objects, WATCH_SCALE)

for obj in [o for o in bpy.data.objects if o.type != "MESH"]:
    bpy.data.objects.remove(obj)


def export(path, finished):
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        export_normals=finished,
        export_texcoords=False,
        export_vertex_color="ACTIVE" if finished else "NONE",
        export_animations=False,
    )


def merge_materials(mesh, finishes):
    """Move each material's color into the vertices, so parts with the same finish draw together."""
    looks = []
    for material in mesh.materials:
        if material:
            shader = material.node_tree.nodes["Principled BSDF"].inputs
            finish = tuple(round(shader[k].default_value, 2) for k in ("Metallic", "Roughness"))
            looks.append((tuple(shader["Base Color"].default_value), finish))
        else:
            looks.append(((1, 1, 1, 1), (1, 1)))  # glTF's default material
    colors = mesh.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
    slots, indices = [], []
    for polygon in mesh.polygons:
        color, finish = looks[polygon.material_index]
        for corner in polygon.loop_indices:
            colors.data[corner].color = color
        if finish not in slots:
            slots.append(finish)
        indices.append(slots.index(finish))
    mesh.materials.clear()
    for finish in slots:
        if finish not in finishes:
            material = finishes[finish] = bpy.data.materials.new(f"metal {finish[0]} rough {finish[1]}")
            material.use_nodes = True
            shader = material.node_tree.nodes["Principled BSDF"].inputs
            shader["Metallic"].default_value, shader["Roughness"].default_value = finish
            shader["Base Color"].default_value = (1, 1, 1, 1)
        mesh.materials.append(finishes[finish])
    # Clearing the materials resets every index, so set them last.
    mesh.polygons.foreach_set("material_index", indices)


def gltf_transform(*args):
    subprocess.run(["bunx", "@gltf-transform/cli@4.5.1", *map(str, args)], check=True)


with tempfile.TemporaryDirectory() as folder:
    full, welded, simple, sharp = (
        Path(folder) / f"{step}.glb" for step in ("full", "welded", "simple", "sharp")
    )
    # Normals split the mesh at every hard edge, which stops it from simplifying, so add them after.
    export(full, finished=False)
    gltf_transform("weld", full, welded)
    gltf_transform("simplify", "--ratio", "0", "--error", "0.002", welded, simple)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(simple))
    finishes = {}
    for mesh in {o.data for o in meshes()}:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=radians(35))
        merge_materials(mesh, finishes)
    export(sharp, finished=True)
    gltf_transform("meshopt", "--quantize-color", "16", sharp, out)
