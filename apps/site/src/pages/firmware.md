---
layout: ../layouts/guide.astro
title: AI agent for firmware and electronics projects | Sprocket
description: Sprocket writes firmware, builds and flashes it with the tools on your computer, reads datasheets and draws checked wiring diagrams for dev-board and module builds.
heading: Write firmware and wire up electronics with an AI agent
intro: Sprocket reads the datasheets, writes the firmware, builds it and flashes it with the tools on your computer. For builds made from dev boards and modules, it also draws a step-by-step wiring diagram that checks every connection.
faqs:
  - question: Which microcontrollers and toolchains does Sprocket support?
    answer: Sprocket runs commands on your computer, so it can use any toolchain that works from the command line there, such as PlatformIO, the Arduino CLI or a vendor SDK. It looks up current docs and datasheets on the web instead of relying on what the model remembers.
  - question: Can Sprocket flash my board?
    answer: Yes. Sprocket runs builds, tests and flashing tools on the computer the board is plugged into. Long-running commands appear above the composer, where you can stop them.
  - question: What does the wiring diagram check?
    answer: Sprocket checks the diagram for invalid pins, some shorts and voltage conflicts between parts. A wire with a problem appears dashed with a warning, and its checklist entry shows the connection.
  - question: Does Sprocket write the app that talks to my device too?
    answer: Yes. Sprocket writes control apps, websites and desktop tools in the same project as the firmware, and it can test web apps in its own browser.
---

## What Sprocket does on a firmware project

- **Research the hardware.** It searches the web and reads datasheets, app notes and reference designs for the chips and modules you use.
- **Write and build the code.** It edits your firmware, runs the build and fixes compiler errors until it passes.
- **Flash and test.** It runs flashing tools and tests on your computer, and can keep commands like a serial monitor running while it works.
- **Write the software around it.** It builds the control app, website or desktop tool that talks to your device.
- **Keep the docs current.** It maintains a bill of materials and assembly instructions for the project.

## Wiring diagrams for dev-board builds

Without a custom PCB, Sprocket prefers breakout and dev boards, ideally with pre-soldered headers. It then draws a wiring diagram for the build:

- Each build step highlights the wires to connect, with a connection checklist.
- The parts list links to where you can buy each part, when a link is available.
- Sprocket checks for invalid pins, some shorts and voltage conflicts using each part's logic level.
- Select a part to focus on its wires, or show the whole circuit at once.

When the project outgrows a breadboard, Sprocket can [design a custom PCB](/pcb-design) in KiCad instead.

## Pick parts that are in stock

Sprocket asks which parts you already have before it researches its own. It compares options, reads each part's datasheet and supplier listing, and checks live JLCPCB and LCSC stock and prices. Once you approve, it can [order the parts](/docs/use/purchases) at an online checkout.

## Projects built with Sprocket's help

- [VarioBot](https://github.com/spikonado/variobot): a modular ROS 2 robot that drives sideways on four Mecanum wheels.
- Meridian One: a smartwatch concept on an ESP32-S3 mainboard.
- A custom driver board for controlling DYNAMIXEL servos in a robot.

## Get started

[Install Sprocket](/docs/install), open your firmware folder and describe the task. The [hardware docs](/docs/use/hardware#electronics-and-firmware) cover firmware, wiring diagrams and parts.
