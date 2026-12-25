# /// script
# dependencies = ["pillow", "numpy"]
# ///
"""Diffs Sprocket's schematic scene against `kicad-cli sch export svg`, page by page.

    uv run tools/kicad/schematic-diff.py <root.kicad_sch> <out-dir> [--px-per-mm 12]

Writes `page-<n>.png` per page, gray where both draw, red where only KiCad draws and blue
where only Sprocket draws, and prints the share of each side's ink the other misses.
Needs `kicad-cli` (set KICAD_CLI to override) and `resvg` (`nix shell nixpkgs#resvg`).
"""

import argparse
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

REPO = Path(__file__).resolve().parents[2]
KICAD_CLI = os.environ.get("KICAD_CLI", str(Path.home() / ".sprocket/connectors/kicad/bin/kicad-cli"))
# Ink closer than this many pixels to the other side's ink counts as matching.
TOLERANCE_PX = 2
BACKGROUND_FILLS = {"sheetFill", "bodyFill", "noteFill"}


def build_scene(root: Path, out: Path) -> None:
    subprocess.run(
        ["cargo", "run", "--quiet", "--release", "-p", "sprocket-kicad", "--example", "schematic", "--", root, out],
        cwd=REPO,
        check=True,
    )


def read_scene(path: Path):
    data = path.read_bytes()
    magic, version, meta_len = struct.unpack_from("<4sII", data)
    if magic != b"SPKS":
        sys.exit(f"{path} is not a scene")
    meta = json.loads(data[12 : 12 + meta_len])
    if meta.get("kind") != "schematic":
        sys.exit(f"{path} is a {meta.get('kind')} scene")
    offset = 12 + (meta_len + 3) // 4 * 4
    layers = []
    for layer in meta["layers"]:
        segments = np.frombuffer(data, "<f4", layer["segments"] * 6, offset).reshape(-1, 6)
        offset += layer["segments"] * 24
        circles = np.frombuffer(data, "<f4", layer["circles"] * 5, offset).reshape(-1, 5)
        offset += layer["circles"] * 20
        triangles = np.frombuffer(data, "<f4", layer["triangleVertices"] * 3, offset).reshape(-1, 3)
        offset += layer["triangleVertices"] * 12
        layers.append((layer, segments, circles, triangles))
    images = [(image, data[offset + image["offset"] : offset + image["offset"] + image["length"]]) for image in meta["images"]]
    return meta, layers, images


def render_ours(layers, images, page: int, size: tuple[int, int], scale: float) -> np.ndarray:
    image = Image.new("L", size, 0)
    for meta, png in images:
        if meta["page"] != page:
            continue
        min_x, min_y, max_x, max_y = (value * scale for value in meta["bbox"])
        picture = Image.open(io.BytesIO(png)).convert("RGBA")
        picture = picture.resize((max(round(max_x - min_x), 1), max(round(max_y - min_y), 1)))
        rgba = np.asarray(picture)
        ink = ((rgba[..., 3] > 127) & (rgba[..., :3].mean(axis=2) < 128)).astype(np.uint8) * 255
        image.paste(255, (round(min_x), round(min_y)), Image.fromarray(ink))
    draw = ImageDraw.Draw(image)

    def dot(x, y, radius):
        draw.ellipse([x * scale - radius, y * scale - radius, x * scale + radius, y * scale + radius], fill=255)

    for layer, segments, circles, triangles in layers:
        # Black-and-white plots leave background fills out.
        if layer["page"] != page or layer["kind"] in BACKGROUND_FILLS:
            continue
        for ax, ay, bx, by, width, _ in segments:
            px = max(width * scale, 1.0)
            draw.line([ax * scale, ay * scale, bx * scale, by * scale], fill=255, width=round(px))
            dot(ax, ay, px / 2)
            dot(bx, by, px / 2)
        for cx, cy, radius, stroke, _ in circles:
            if stroke > 0:
                outer = (radius + stroke / 2) * scale
                box = [cx * scale - outer, cy * scale - outer, cx * scale + outer, cy * scale + outer]
                draw.ellipse(box, outline=255, width=max(round(stroke * scale), 1))
            else:
                dot(cx, cy, radius * scale)
        for i in range(0, len(triangles) - 2, 3):
            draw.polygon([(x * scale, y * scale) for x, y, _ in triangles[i : i + 3]], fill=255)
    return np.asarray(image) > 127


def render_kicad(root: Path, number: str, size: tuple[int, int], work: Path) -> np.ndarray | None:
    out = work / f"kicad-{number}"
    out.mkdir()
    subprocess.run(
        [KICAD_CLI, "sch", "export", "svg", "--black-and-white", "--no-background-color", "--pages", number, "-o", out, root],
        check=True,
        capture_output=True,
    )
    svgs = list(out.glob("*.svg"))
    if len(svgs) != 1:
        return None
    png = work / f"kicad-{number}.png"
    subprocess.run(
        ["resvg", "--width", str(size[0]), "--height", str(size[1]), svgs[0], png], check=True, capture_output=True
    )
    rgba = np.asarray(Image.open(png).convert("RGBA"))
    return (rgba[..., 3] > 127) & (rgba[..., :3].mean(axis=2) < 128)


def grow(mask: np.ndarray) -> np.ndarray:
    image = Image.fromarray(mask.astype(np.uint8) * 255)
    return np.asarray(image.filter(ImageFilter.MaxFilter(2 * TOLERANCE_PX + 1))) > 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--px-per-mm", type=float, default=12.0)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    root = args.root.resolve()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        scene = work / "scene.spks"
        build_scene(root, scene)
        meta, layers, images = read_scene(scene)
        print(f"{'page':<40} {'kicad ink missed':>17} {'extra ink':>10}")
        seen = set()
        for index, page in enumerate(meta["pages"]):
            label = f"{index} {page['path'] if index else 'root'} ({page['name']})"
            # kicad-cli selects pages by number, so repeated numbers can't be told apart.
            if page["error"] or not page["number"] or page["number"] in seen:
                print(f"{label:<40} skipped")
                continue
            seen.add(page["number"])
            width, height = page["paper"]
            size = (round(width * args.px_per_mm), round(height * args.px_per_mm))
            kicad = render_kicad(root, page["number"], size, work)
            if kicad is None:
                print(f"{label:<40} kicad-cli wrote no single page")
                continue
            ours = render_ours(layers, images, index, size, args.px_per_mm)
            missed = kicad & ~grow(ours)
            extra = ours & ~grow(kicad)
            print(f"{label:<40} {missed.sum() / max(kicad.sum(), 1):>16.1%} {extra.sum() / max(ours.sum(), 1):>10.1%}")
            picture = np.full((*kicad.shape, 3), 255, np.uint8)
            picture[kicad | ours] = (150, 150, 150)
            picture[missed] = (220, 30, 30)
            picture[extra] = (30, 80, 230)
            Image.fromarray(picture).save(args.out / f"page-{index}.png")


if __name__ == "__main__":
    main()
