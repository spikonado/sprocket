---
layout: ../layouts/guide.astro
title: AI CAD agent for enclosures and 3D-printed parts | Sprocket
description: Sprocket designs parametric parts, enclosures and assemblies in SolidCraft, checks fit and interference, and exports STEP, STL and 3MF files for 3D printing and manufacturing.
heading: Design enclosures and 3D-printable parts with an AI agent
intro: Sprocket models parametric parts, enclosures and assemblies in SolidCraft. It fits them around your real components, checks for interference and exports files for 3D printing and manufacturing.
faqs:
  - question: Which CAD tool does Sprocket use?
    answer: Sprocket designs mechanical parts in SolidCraft, a parametric CAD tool. Install it from Settings, under Integrations. For 3D models, materials, renders and animation, Sprocket uses Blender.
  - question: Which file formats can it export?
    answer: SolidCraft designs export to STEP, STL and 3MF, and to URDF for robots. The built-in viewer opens STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF and PLY files.
  - question: Can Sprocket design an enclosure around my circuit board?
    answer: Yes. Sprocket imports the 3D models of your board and parts when they exist and measures mounting holes and connectors from the geometry. When no model exists, it uses datasheet or your dimensions and states its assumptions.
  - question: Can I edit the design after Sprocket makes it?
    answer: Yes. The models are parametric and stay in your project folder. Ask Sprocket for a change, or open the design in the SolidCraft app.
---

## How Sprocket designs a part

1. **Clarify the brief.** When your request leaves them open, Sprocket asks about the form factor, manufacturing process, how parts are held in place, wiring and component orientation.
2. **Start from real parts.** It imports 3D models of your boards, motors and connectors when they exist and measures mounting holes, mating faces and component envelopes from the geometry.
3. **Model with clearance.** It reserves space for mated connectors, cable bend radii, moving parts and screwdriver access. It sizes each outer dimension from the wall thickness, part sizes and clearances, and states that stack-up when it presents the design.
4. **Hold parts mechanically.** Internal parts are held by their own mounting holes, standoffs, clamps or snap-fits. Sprocket uses adhesive only when you ask for it.
5. **Check the fit.** It runs interference checks across every body, fastener and imported part until there are no unintended overlaps, and checks that each fastener and lid feature lines up with its boss, hole, slot or lip.
6. **Export.** It exports STEP for manufacturing, STL or 3MF for 3D printing, and URDF for robot models.

## Inspect the model in the thread

3D models open as interactive previews beside the conversation. Rotate, pan and zoom to check them, or open the viewer fullscreen for small details. Sprocket also reviews orthographic and section renders of internal interfaces, not only the outside.

## Renders and animation

With the Blender integration, Sprocket creates 3D scenes, materials, renders and animations. Use it for product shots of the finished design or exploded views of an assembly.

## Parts made with Sprocket's help

- [VarioBot](https://github.com/spikonado/variobot): a modular ROS 2 robot with a 3D-printed round chassis, four motor bays and trays for its LiDAR and battery.
- The CyberKickers soccer robot's four-wheel chassis.
- The case of Meridian One, a smartwatch concept with a camera in the crown.

## Get started

[Install Sprocket](/docs/install), then install SolidCraft from **Settings → Integrations**. The [hardware docs](/docs/use/hardware#mechanical-design) cover the tools. If the part houses a custom board, Sprocket can [design the PCB](/pcb-design) in the same project.
