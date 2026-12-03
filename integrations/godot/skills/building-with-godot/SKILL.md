---
name: building-with-godot
description: Use when creating, editing, testing, or running Godot 4 games and projects.
---

# Godot

Use `godot` on `PATH`. Run `godot --version` and `godot --help` for the installed build, and match that version in the [Godot documentation](https://docs.godotengine.org/en/stable/).

## Workflow

1. Edit project text files directly. Open the editor when the task needs visual tools.
2. After creating a project or adding assets, run a headless editor import before running scripts or tests so generated import data exists.
3. Check changed GDScript for parse errors, then run the affected scenes or tests to verify behavior.
4. For visual changes, render and inspect screenshots with `parse_file` before handing off. Let the scene settle before capture. Use the [CLI reference](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html) or rendering docs for capture options.
5. When leaving the editor or game open for the user, detach the process so the window stays open after the command exits.
