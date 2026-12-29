---
layout: ../layouts/guide.astro
title: AI agent for PCB design in KiCad | Sprocket
description: Sprocket is an open source AI agent that designs circuit boards in KiCad. It picks parts, draws schematics, routes boards, runs ERC and DRC, and exports Gerbers and a BOM.
heading: An AI agent that designs circuit boards in KiCad
intro: Describe the board you need. Sprocket picks the parts, draws the schematic, lays out and routes the PCB, runs KiCad's checks and exports the files a manufacturer needs.
faqs:
  - question: Does Sprocket work with my existing KiCad projects?
    answer: Yes. Sprocket can create new boards or change existing ones. It edits the KiCad files in your project folder, so you can open them in KiCad at any point. If your files use an older KiCad format, it asks before saving, because saving upgrades the format.
  - question: Do I need to install KiCad myself?
    answer: No. Open Settings, then Integrations, and install KiCad on the computer that runs the agent. Sprocket sets up KiCad with its command-line tools, its Python API and a routing toolkit.
  - question: Can Sprocket order the boards it designs?
    answer: Sprocket exports Gerbers, pick-and-place files and a BOM for the manufacturer you choose. It can also place the order at an online checkout after you approve the purchase with your passkey.
  - question: Does every project need a custom PCB?
    answer: No. Sprocket asks before designing a custom board. For builds made from dev boards and modules, it draws a step-by-step wiring diagram instead.
  - question: Which AI model designs the board?
    answer: You choose. Use a ChatGPT, Claude or Grok subscription, an API key from a provider such as OpenAI, Anthropic or Google, or the AI usage included in a Sprocket plan.
---

## From idea to fabrication files

Sprocket works through a board in the same order an engineer would, and it shows its work in the thread as it goes.

1. **Choose parts.** It compares components, reads their datasheets and checks live JLCPCB and LCSC stock and prices. It asks which parts you already have or prefer first.
2. **Draw the schematic.** Every part gets its manufacturer, part number and datasheet link. Values are written with units, like `10 kΩ`.
3. **Lay out the board.** Sprocket asks which manufacturer and service tier you'll order from, then sets that service's minimums as the board's design rules.
4. **Route it.** Sprocket routes critical nets and differential pairs first, then routes the rest in one pass and cleans up the copper.
5. **Check and export.** It runs ERC and DRC after each save, fixes what they find and exports Gerbers, pick-and-place files and a BOM.

## Checks beyond ERC and DRC

ERC passes on designs that would still damage parts. Before Sprocket calls a schematic done, it checks the netlist for:

- Pins against their absolute maximum ratings while the board is unpowered, partly powered and powered, including back-powering through connectors.
- Regulator feedback wiring against the datasheet's output equation.
- Strap and boot pins at the supply present when the chip samples them.
- I/O voltage tolerance where a pin sees another rail.
- Each order in which you can plug in cables, batteries and supplies.

KiCad's DRC can miss a track that shorts two nets, so Sprocket also runs a separate short check on every routed board.

## Layout rules it follows

- One unbroken ground plane, with power, digital and analog parts placed in separate areas.
- Decoupling capacitors about 1 mm from the supply pin they serve.
- Impedance-controlled routing for differential pairs and RF feeds, computed from the board's stackup. When the stackup can't reach a target, Sprocket tells you instead of forcing it.
- Connectors at the board edge, with each edge connector rendered from outside the board to confirm it faces out.
- A 3D model on every footprint, downloaded from the manufacturer or distributor when KiCad's libraries lack one.

## Review the board in the thread

Click a KiCad project card to open its schematic, PCB layout and 3D view beside the conversation. Use **Layers** to inspect the copper, and click any item to see its details. The [hardware docs](/docs/use/hardware#view-designs) cover the viewers.

## Boards made with Sprocket

- [RP2350 dev board](https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5): a four-layer board with Wi-Fi, Bluetooth LE, LiPo charging, 8 MB of PSRAM and microSD storage, made by Claude Opus 5.5 running in Sprocket on PCBBench.
- [uECG](https://github.com/TTF-fog/uECG): a wireless ECG board that measures 18.92 × 18.60 mm.
- A custom driver board for DYNAMIXEL servos, and the ESP32-S3 mainboard of the Meridian One smartwatch concept.

See them on the [homepage](/#projects).

## Get started

[Install Sprocket](/docs/install), then install KiCad from **Settings → Integrations**. Open a project folder and describe your board. If the board goes in a case, Sprocket can also [design the enclosure](/cad-design) and [write the firmware](/firmware).
