---
name: designing-cad
description: 'Use when creating or editing SolidCraft 3D CAD models, enclosures, or assemblies, checking geometry or interference, or exporting STEP, STL, 3MF, or URDF files from SolidCraft.'
---

Connect to the SolidCraft integration and call `skill_reference` to load the upstream skill for your task, plus `solidcraft-checking` when creating or editing a design. Follow that guidance alongside the rules below.

## Before modeling

- Clarify form factor, manufacturing process, retention method, wiring or interconnect style, and component orientation when the request leaves them open.
- When designing around existing parts or electronics, fetch and import their 3D models when available, then measure mounting holes, mating faces, and component envelopes directly from the geometry. When no model exists, use datasheet or user-supplied dimensions and state any assumptions.
- Check datasheets or imported models for mating hardware, connectors, and cables before sizing the design.

## Mechanical design

- Retain internal parts mechanically with their existing mounting holes, standoffs, clamps, or snap-fits. Use adhesives only when the user asks for them.
- Reserve explicit clearance envelopes for mated connectors, cable bend radii, moving parts, and fastener or tool access.
- Size each outer axis from a stack-up of wall thickness, part dimensions, and required clearance. State that stack-up when presenting the design.

## Verification and handoff

- Run `inspect.interference` across all designed bodies, fasteners, imported parts, and clearance envelopes until unintended overlaps are zero.
- Verify in world coordinates that every fastener, clamp, or lid feature aligns with its intended mating geometry, such as a boss, hole, slot, or lip.
- Inspect orthographic and section renders of internal interfaces in addition to exterior views.
- When opening a design in the SolidCraft app, launch it detached from the shell command, such as with `systemd-run --user` on Linux, so exiting the command does not close the window.
