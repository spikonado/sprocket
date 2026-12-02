---
name: creating-with-blender
description: Use when creating or editing Blender scenes, materials, animations, or renders, running Blender headlessly, or editing a live Blender session over MCP.
---

# Blender

Use the `blender` CLI and Python API for file-based work, and the official [Blender Lab MCP](https://www.blender.org/lab/mcp-server/) to inspect or edit a running desktop session. Keep the two separate. A background CLI process edits files on disk, not the open window.

## Native app and CLI

Check the installed version with `blender --version` before reading versioned API docs. Launch `blender path/to/scene.blend` for the desktop app, or run headless Python:

```sh
blender --background --disable-autoexec path/to/input.blend --python-exit-code 1 --python path/to/script.py
```

For a new scene, replace the input file with `--factory-startup`. Blender processes arguments in order, so load the file before running the script and set render options before rendering.

Use the installed version's [Python API reference](https://docs.blender.org/api/) and [command-line documentation](https://docs.blender.org/manual/en/latest/advanced/command_line/index.html). Run scripts inside Blender's bundled Python, which provides `bpy`, instead of installing a separate `bpy` package. Save edits explicitly with `bpy.ops.wm.save_as_mainfile`, writing to a new path unless the user asked to overwrite it. Render and inspect the output image or viewport before delivering visual work.

## Live MCP

Sprocket runs Blender Lab's server from its pinned official repository as `built-in:local:blender`. Use that built-in server instead of the unrelated `blender-mcp` package on PyPI, which does not work with the official extension.

Follow the upstream [installation guide](https://www.blender.org/lab/mcp-server/) and [stdio setup](https://projects.blender.org/lab/blender_mcp/wiki/Setup):

1. Open Blender 5.1 or newer and install the official MCP extension from the Blender Lab repository linked in the guide.
2. Enable the extension. In its preferences, keep the bridge on `localhost:9876` and start it for the session. Enable online access if the extension requests it.
3. Skip manual MCP client config. Sprocket runs the stdio server directly; inspect its tools with `service_describe` and `service_tool_describe` on `built-in:local:blender`.

The bridge runs Python with the Blender process's full permissions. Explain this before enabling it, keep it loopback-only, and stop it after use. Upstream recommends an isolated machine or VM without sensitive data. Save or back up unsaved work before editing the live scene. If the bridge cannot connect, check the extension and running instance instead of falling back to a background copy.
