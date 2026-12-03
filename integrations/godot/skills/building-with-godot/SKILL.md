---
name: building-with-godot
description: Use when creating, editing, testing, or running Godot 4 games and projects.
---

# Godot

Use `godot` on `PATH` together with the upstream [Godot documentation](https://docs.godotengine.org/en/stable/) and [CLI reference](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html).

## Workflow

- Edit `.gd`, `.tscn`, `.tres`, `.gdshader`, and `project.godot` directly as plain text.
- Run `godot --headless --path . --import` after creating a project or adding assets so `.godot/` caches and UIDs are generated before running scripts or tests.
- Validate GDScript with `godot --headless --path . --check-only -s <script.gd>` and run headless `SceneTree` verification or test scripts with `godot --headless --path . -s <script.gd>`.
- Verify visual changes by rendering and inspecting screenshots with `parse_file` before handing off. Capture a viewport after a few frames settle with `get_viewport().get_texture().get_image().save_png(...)`, or render frames with `--write-movie` and `--quit-after`.
- When opening the Godot Editor with `godot --editor --path .` or launching the game with `godot --path .` for the user, detach the process so exiting the shell command does not close the window.
