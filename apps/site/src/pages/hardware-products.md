---
layout: ../layouts/guide.astro
title: Build a hardware product end to end with AI | Sprocket
description: One open source AI agent for the whole hardware product. Sprocket picks parts, designs the PCB and enclosure, writes firmware and the app, renders it and orders parts once you approve.
heading: Build a hardware product from idea to order with one AI agent
intro: Sprocket keeps the electronics, mechanical parts and software of a product in one project. It picks the parts, designs the board and the enclosure, writes the firmware and the app, and orders what you need once you approve.
faqs:
  - question: Do I need to know CAD or PCB design to use Sprocket?
    answer: No. Describe what you want to build and Sprocket asks about the details it needs, like the form factor or the manufacturer you'll order from. You can review each design in the built-in viewers and ask for changes.
  - question: Which tools do I need to install?
    answer: Install KiCad for circuit boards, SolidCraft for mechanical parts and Blender for renders from Settings, under Integrations. Parts research, wiring diagrams and the design viewers work without any of them.
  - question: How does Sprocket pay for parts?
    answer: Sprocket pays at an online checkout with a card you saved in Agentcard. You approve each purchase with your passkey unless you turned on auto-approval in Agentcard, and Sprocket never sees the card number.
  - question: Can several agents work on the product at once?
    answer: Yes. Sprocket can split independent tasks across subagents, such as researching parts while another agent reviews the design. Each subagent appears under its parent thread.
---

## One project for the whole product

| Stage       | What Sprocket does                                                                   | Tool                    |
| ----------- | ------------------------------------------------------------------------------------ | ----------------------- |
| Research    | Reads datasheets and compares parts, with live JLCPCB and LCSC stock and prices      | Web research            |
| Electronics | Draws wiring diagrams for dev-board builds, or designs a custom PCB with ERC and DRC | Wiring diagrams, KiCad  |
| Mechanical  | Models the enclosure and parts around your real components and checks interference   | SolidCraft              |
| Firmware    | Writes, builds and flashes firmware with the tools on your computer                  | Your toolchain          |
| Software    | Builds the app, website or game that goes with the device, and tests it in a browser | Your toolchain, browser |
| Visuals     | Creates product renders and animations                                               | Blender                 |
| Build       | Maintains the BOM and assembly instructions, and exports manufacturing files         | KiCad, SolidCraft       |
| Order       | Buys parts, tools and manufacturing at an online checkout after you approve          | Agentcard               |

Because one agent works on the whole project, each part can build on the others. The enclosure can use the board's mounting holes and connector positions, and the firmware can use the pins in the schematic.

## You approve the decisions that matter

When Sprocket needs a decision, like where to mount a camera, it asks in the composer with options to pick from. You can write your own answer or let it decide. Purchases always show the amount and the store, and need your approval unless you turned on auto-approval in Agentcard.

## Work on your computer, with your tools

Sprocket works in a folder on your computer. It runs KiCad, SolidCraft, Blender, compilers and tests there, so your designs stay as normal files you can open in those tools. Threads sync to the cloud so your other computers can open them. The [data and privacy docs](/docs/account/data-and-privacy) list what syncs.

Sprocket can also use Git branches, open pull requests and follow their checks and reviews, so hardware changes get the same review as code.

## Products built with Sprocket's help

- [VarioBot](https://github.com/spikonado/variobot): a modular ROS 2 robot with a 3D-printed chassis, a LiDAR tray, a battery tray and four Mecanum wheels.
- Meridian One: a smartwatch concept with a camera in the crown, muscle sensors in the knit band and an ESP32-S3 mainboard.
- The CyberKickers soccer robot, whose four omni wheels let it move sideways while it faces the ball.

See them on the [homepage](/#projects).

## Go deeper

- [Design the PCB in KiCad](/pcb-design)
- [Design the enclosure and 3D-printed parts](/cad-design)
- [Write the firmware and wire it up](/firmware)
- [Compare Sprocket with general coding agents](/compare/coding-agents)
- [Hardware development docs](/docs/use/hardware)
