import { prompt, say, think, tool, work } from '../rows';
import type { DemoThread, DemoTurn } from '../types';

const SCHEMATIC = 'hardware/rp2350-devboard.kicad_sch';
const BOARD = 'hardware/rp2350-devboard.kicad_pcb';

const BUILD = 'kicad-python tools/build.py';

const ERC = `kicad-cli sch erc --severity-all --format json -o scratch/erc.json ${SCHEMATIC}`;

const DRC = `kicad-cli pcb drc --refill-zones --schematic-parity --severity-all --format json -o scratch/drc.json ${BOARD}`;

const ROUTE = `kicad-route ${BOARD} scratch/routed.kicad_pcb --layers F.Cu In1.Cu In2.Cu B.Cu --layer-costs 1 -1 2 3 --strict-sizes --no-fix-drc-settings`;

const RADIO_TASK =
	'Compare the Raspberry Pi RM2 and an ESP32-C3-WROOM-02 as the Wi-Fi and BLE radio for an RP2350A board that PCBWay assembles on one side. Cover pico-sdk support, the pins each one takes, antenna keepout and LCSC stock. No edits. Return a recommendation and the exact pin wiring.';

const POWER_TASK =
	'Read-only electrical review of the exported netlist scratch/netlist.xml, power block only: J1, U4, U5 (BQ24074), U6 (TPS63001), Q1, Q2, J2. Check EN1/EN2, ILIM, ISET and TMR against the datasheet, the USB budget, and the battery path. No edits. Return must-fix findings with numbers.';

const radio: DemoThread = {
	id: 'rp2350-radio',
	parentId: 'rp2350',
	title: 'RM2 or ESP32-C3 for Wi-Fi',
	model: 'gpt-6.1-sol',
	effort: 'medium',
	minutesAgo: 70,
	turns: [
		{
			steps: [
				prompt(RADIO_TASK),
				work(
					tool('scrape_url', 'https://datasheets.raspberrypi.com/rm2/rm2-product-brief.pdf'),
					tool(
						'scrape_url',
						'https://raw.githubusercontent.com/raspberrypi/pico-sdk/master/src/boards/include/boards/pico2_w.h'
					),
					tool(
						'parse_file',
						'https://www.espressif.com/sites/default/files/documentation/esp32-c3-wroom-02_datasheet_en.pdf'
					),
					tool('lookup_parts', 'RMC20452T, ESP32-C3-WROOM-02-N4'),
					think(
						'Comparing the two',
						'The RM2 is the radio on the Pico 2 W. Wired the same way on GPIO23, 24, 25 and 29, it works with `pico_cyw43_arch` and the stock MicroPython build, with no firmware on the radio itself. The ESP32-C3 needs its own firmware and a UART protocol, plus its own boot and strapping pins. Both are castellated and fit a one-sided build. The RM2 is 16.5 × 10 mm against 18 × 20 mm.'
					)
				),
				say(`Use the RM2.

| | Raspberry Pi RM2 | ESP32-C3-WROOM-02-N4 |
| --- | --- | --- |
| Software | pico-sdk \`pico_cyw43_arch\`, as on the Pico 2 W | Separate firmware, custom UART protocol |
| RP2350 pins | GPIO23, 24, 25, 29 | 2 UART pins, plus EN and BOOT |
| Size | 16.5 × 10 mm | 18 × 20 mm |
| LCSC price | $6.61 (C49451547) | $2.37 |

Wire it as the Pico 2 W does: WL_ON on GPIO23, data on GPIO24, CS on GPIO25, clock on GPIO29. Its 3 WL_GPIO pins are free for the board to use. Keep copper and parts out of the area beyond the antenna end, on every layer.

The RM2 costs $4.24 more per board. In return the board needs no radio firmware.`)
			]
		}
	]
};

const powerReview: DemoThread = {
	id: 'rp2350-power-review',
	parentId: 'rp2350',
	title: 'Power block review',
	model: 'gpt-6.1-sol',
	effort: 'medium',
	minutesAgo: 60,
	turns: [
		{
			steps: [
				prompt(POWER_TASK),
				work(
					tool('exec_cmd', 'grep -A12 -E \'ref="(U5|U6|Q1|Q2|R10|R11)"\' scratch/netlist.xml'),
					tool('exec_cmd', "grep -B2 -A6 'CHG_TS' scratch/netlist.xml"),
					tool(
						'scrape_url',
						'https://www.ti.com/lit/ds/symlink/bq24074.pdf (query "KILIM KISET EN1 EN2 input current limit")'
					),
					tool(
						'scrape_url',
						'https://www.ti.com/lit/ds/symlink/tps63001.pdf (query "minimum input voltage output current")'
					),
					think(
						'Running the numbers',
						"CHG_TS only reaches U5's TS pin. With TS floating, the BQ24074 sees the cell as out of its temperature range and never charges. ISET is R11 = 2 kΩ, so fast charge is 890 / 2000 = 445 mA. ILIM is R10 = 1.74 kΩ, so the input limit is 1550 / 1740 = 890 mA, and a USB 2.0 host port only promises 500 mA. U6 holds 3.3 V down to a 3.0 V cell. The cell current from U5 BAT to Q1 runs through a 0.15 mm neck."
					)
				),
				say(`Three findings and two notes.

1. **TS floats, must fix.** CHG_TS goes nowhere but U5. The BQ24074 reads a floating TS as a cell outside its temperature range and won't charge. Add 10 kΩ from TS to GND, or a 10 kΩ NTC on the cell.
2. **Input limit, fix or document.** R10 (1.74 kΩ) sets the input limit to about 890 mA. A USB 2.0 host port only promises 500 mA. A USB-C charger is fine.
3. **VBAT neck, fix before high loads.** The battery path from U5's BAT pins to Q1 narrows to 0.15 mm. That's too thin for the 1 A or so U6 can pull from a low cell at full load.
4. Note: R11 (2 kΩ) sets fast charge to 445 mA. That stays under 1C only for cells of 450 mAh or more.
5. Note: Q1 only blocks a reversed cell while USB is unplugged. With USB in, U5 drives BAT.`)
			]
		},
		{
			steps: [
				prompt('Re-check TS and R10 on the new scratch/netlist.xml after my patch. No edits.'),
				work(tool('exec_cmd', "grep -B2 -A6 -E 'CHG_TS|CHG_ILIM' scratch/netlist.xml")),
				say(
					'TS now has 10 kΩ to GND, so U5 will charge. R10 is unchanged at 1.74 kΩ, so the 890 mA input limit stands. Nothing new in the power block.'
				)
			]
		}
	]
};

const design: DemoTurn = {
	chapter: 'pcb',
	steps: [
		prompt(
			"Design an RP2350 dev board with QSPI flash and PSRAM, USB-C, LiPo charging with power path, Wi-Fi and BLE, microSD, Qwiic and an RGB LED. Lay it out for PCBWay turnkey assembly with every part on top. Nobody's around to answer questions, so decide and write down why."
		),
		work(
			think(
				'Planning the work',
				'RP2350A with 16 MB flash and an APS6404L PSRAM on QSPI CS1. A BQ24074 charger with power path feeding a TPS63001 buck-boost keeps 3.3 V up as the cell runs down. I will build the schematic and board from `tools/build.py` through the KiCad API, so reviewers read netlists instead of sheets. The radio choice and the power review can run in parallel.'
			),
			tool('read_skill', '$designing-pcbs'),
			tool('read_skill', '$selecting-hardware-parts'),
			tool('spawn_subagent', RADIO_TASK),
			tool(
				'scrape_url',
				'https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf (query "VREG_VIN VREG_AVDD decoupling core regulator inductor")'
			),
			tool(
				'scrape_url',
				'https://www.pcbway.com/capabilities.html (query "4 layer minimum trace clearance via in pad")'
			),
			tool(
				'lookup_parts',
				'RP2350A, W25Q128JVSIQ, APS6404L-3SQR-SN, BQ24074RGTR, TPS63001DRCR, USBLC6-2SC6, USB4105-GF-A, 1040310811, ABM8-272-T3, WS2812B-2020-V6'
			),
			tool('poll_subagent', 'RM2 or ESP32-C3 for Wi-Fi'),
			tool('apply_patch', 'tools/build.py\ntools/parts.py'),
			tool('exec_cmd', BUILD),
			tool('exec_cmd', ERC),
			tool(
				'exec_cmd',
				`kicad-cli sch export netlist --format kicadxml -o scratch/netlist.xml ${SCHEMATIC}`
			),
			tool('spawn_subagent', POWER_TASK),
			tool('apply_patch', 'tools/place.py'),
			tool('exec_cmd', `kicad-python tools/place.py && ${ROUTE}`),
			tool('exec_cmd', DRC),
			think(
				'Reading the first DRC',
				'433 violations and 197 unconnected items. Most are cosmetic or placement: 62 silk overlaps, 46 silk over copper, 31 courtyard overlaps. The real ones are 9 clearance, 4 hole clearance and 4 shorting items, all around U1, where the router squeezed 0.127 mm tracks between the decoupling caps. Spread the caps and keep every via out of the RP2350 pads before routing again.'
			),
			tool('apply_patch', 'tools/place.py'),
			tool('exec_cmd', `kicad-python tools/place.py && ${ROUTE} && ${DRC}`),
			tool('apply_patch', 'tools/place.py\ntools/route_rules.py'),
			tool('exec_cmd', `kicad-python tools/place.py && ${ROUTE} && ${DRC}`),
			tool('poll_subagent', 'Power block review'),
			think(
				'Merging the review',
				'The review found a floating TS pin, which would stop the charger from ever charging. I added the 10 kΩ to GND through `tools/build.py`, which rebuilds the board from scratch, and DRC jumped from 5 back to 174. The rebuild dropped the hand-fixed routes around U5. Revert that, then add the resistor to the routed board instead.'
			),
			tool('exec_cmd', 'git checkout -- hardware/ && kicad-python tools/add_ts_resistor.py'),
			tool('exec_cmd', DRC),
			tool(
				'exec_cmd',
				`kicad-cli sch export netlist --format kicadxml -o scratch/netlist.xml ${SCHEMATIC}`
			),
			tool(
				'control_subagent',
				'send: Re-check TS and R10 on the new scratch/netlist.xml after my patch. No edits.'
			),
			tool('apply_patch', 'tools/route_rules.py'),
			tool('exec_cmd', DRC),
			tool('poll_subagent', 'Power block review'),
			tool('exec_cmd', ERC),
			tool(
				'exec_cmd',
				'kicad-cli pcb export step --subst-models -o scratch/board.step hardware/rp2350-devboard.kicad_pcb && kicad-python tools/check_assembly.py scratch/board.step'
			),
			tool(
				'exec_cmd',
				`kicad-cli sch export bom --fields "Reference,Value,MPN,LCSC,\\\${QUANTITY}" --group-by Value,MPN -o fab/bom.csv ${SCHEMATIC}`
			),
			tool('apply_patch', 'hardware/bom.md\ndocs/assembly.md\nREADME.md'),
			tool('bind_artifact', 'hardware/bom.md'),
			tool('bind_artifact', 'docs/assembly.md')
		),
		say(`The board is done. ERC and DRC both report 0, with 0 unconnected items and no schematic parity issues.

\`\`\`mermaid
xychart-beta
    title "DRC violations per routing pass"
    x-axis ["1", "2", "3", "4", "5", "6", "7", "merge", "fix", "final"]
    y-axis "Violations" 0 --> 450
    line [433, 183, 49, 26, 11, 7, 5, 174, 4, 0]
\`\`\`

Most of the first 433 were silkscreen and courtyard overlaps. The real problems were 17 clearance, hole and short violations around the RP2350, where the router packed 0.127 mm tracks between the decoupling caps. The jump to 174 was my mistake: I added the power review's fix by rebuilding the whole board, which dropped the hand-fixed routes around U5. I reverted it and patched the routed board instead.

kicad:hardware/rp2350-devboard.kicad_pro

Decisions I made without you:

| Choice | Why |
| --- | --- |
| Raspberry Pi RM2 for Wi-Fi and BLE | Works with pico-sdk like a Pico 2 W, no radio firmware. $4.24 more than an ESP32-C3 |
| 28 × 78.54 mm, 4 layers | Breadboard width with 2 × 14 header holes. Inner layers keep ground under the QSPI and USB pairs |
| All parts on top | PCBWay assembles one side, so you pay for one stencil and one pass |
| Resin-filled, capped vias | 82 vias touch SMD pads |

artifact:bom

artifact:bring-up

A power review subagent found 3 issues, and they're handled like this:

- **TS floating.** Fixed with 10 kΩ to GND. Without it the charger would never have charged.
- **890 mA input limit.** Kept, so a USB-C charger can run the board and charge at full speed. A USB 2.0 host port only promises 500 mA, and the README says so.
- **0.15 mm VBAT neck.** Widening it means moving Q1, so it is a known issue for rev B. Don't draw high current from the cell on rev A.

No board has been built. Everything above is ERC, DRC, the 3D model and datasheet review.`)
	]
};

const firmware: DemoTurn = {
	chapter: 'firmware',
	steps: [
		prompt(
			'Write bring-up firmware for rev A with pico-sdk. Blink the RGB LED, start the RM2 and print the battery voltage over USB.'
		),
		work(
			think(
				'Planning the firmware',
				'The board wires the RM2 like a Pico 2 W, so a board header based on `pico2_w.h` covers the radio. Two differences: WL_GPIO0 is not connected, so there is no CYW43 LED, and GPIO29 is only the radio clock, so there is no VSYS sense. The WS2812B on GPIO22 needs PIO, and pico-examples has a ws2812 program for it. VBAT/2 reaches GPIO28 through R14 and R15 while Q2 is on.'
			),
			tool(
				'scrape_url',
				'https://raw.githubusercontent.com/raspberrypi/pico-sdk/master/src/boards/include/boards/pico2_w.h'
			),
			tool(
				'scrape_url',
				'https://raw.githubusercontent.com/raspberrypi/pico-examples/master/pio/ws2812/ws2812.pio'
			),
			tool(
				'apply_patch',
				'firmware/CMakeLists.txt\nfirmware/boards/rp2350_devboard.h\nfirmware/src/main.c\nfirmware/src/battery.c\nfirmware/src/battery.h\nfirmware/src/ws2812.pio'
			),
			tool('exec_cmd', 'cmake -S firmware -B firmware/build && cmake --build firmware/build -j8'),
			think(
				'Checking the battery reading',
				'It builds. The divider on GPIO28 is high impedance, and RP2350 erratum E9 lets the pad leak through its digital input on a source like that. `adc_gpio_init` turns the digital input off, so the reading holds.'
			),
			tool('exec_cmd', 'picotool info -a firmware/build/devboard.uf2')
		),
		say(`\`firmware/build/devboard.uf2\` builds with no warnings.

| Part | What the firmware does |
| --- | --- |
| WS2812B on GPIO22 | Blinks green once a second through PIO |
| RM2 | Starts through \`pico_cyw43_arch\` and reads USB power on WL_GPIO2 |
| Battery | Reads VBAT/2 on GPIO28 and prints \`VBAT <mV> mV, USB on\` every second, with \`low\` under 3.3 V |

To flash a board, hold BOOTSEL while you plug it in and copy the .uf2 to the drive that appears. If the RM2 doesn't start, the serial console prints \`RM2 did not start\` and the LED stays off.

No board exists yet, so this has only been compiled.`)
	]
};

const order: DemoTurn = {
	chapter: 'order',
	steps: [
		prompt(
			'Order 5 assembled boards from PCBWay with the fab package. Cheapest shipping to my saved address. Go ahead if the total is under $450.'
		),
		work(
			tool('read_skill', '$paying-at-checkout'),
			tool('read_skill', '$using-the-signed-in-browser'),
			tool(
				'lookup_parts',
				'RP2350A ×5, RMC20452T ×5, APS6404L-3SQR-SN ×5, W25Q128JVSIQ ×5, BQ24074RGTR ×5, TPS63001DRCR ×5, AOTA-B201610S3R3-101-T ×5'
			),
			think(
				'Checking stock',
				'All 38 placed lines are in stock for 5 boards. L1 has 340 left, which is enough, but the substitute in the BOM is the fallback if PCBWay runs short.'
			),
			tool('exec_cmd', 'ls fab/ && sha256sum -c fab/SHA256SUMS'),
			tool('exec_cmd', 'agent-browser open https://www.pcbway.com/orderonline.aspx'),
			tool(
				'exec_cmd',
				'agent-browser upload "input[type=file]" fab/rp2350-devboard-gerbers.zip && agent-browser snapshot -i'
			),
			tool(
				'exec_cmd',
				'agent-browser upload "#bomFile" fab/rp2350-devboard-bom-pcbway.csv && agent-browser upload "#centroidFile" fab/rp2350-devboard-centroid.csv'
			),
			tool('exec_cmd', 'agent-browser snapshot -i'),
			think(
				'Reading the quote',
				'PCBWay read the Gerbers as 4 layers, 28 × 78.54 mm. I set ENIG, resin-filled and capped vias, and added the via note to the remarks. Quote for 5: PCB $156.77, assembly $88.00, parts $129.35. Parts are $7.34 over the LCSC estimate, mostly the RM2. DHL is the cheapest shipping at $31.52, so the total is $405.64.'
			),
			tool('exec_cmd', 'agent-browser find role button click --name "Submit order"'),
			tool('exec_cmd', 'agent-browser wait --text "Audit passed" --timeout 3600000'),
			tool('card_checkout', '$405.64 USD at PCBWay'),
			tool('poll_checkout', 'Approved'),
			tool('exec_cmd', 'agent-browser wait --text "Order placed" && agent-browser snapshot -i'),
			tool('report_order', 'ordered')
		),
		say(`Ordered. PCBWay's engineers approved the files, and the total came to **$405.64**, under your $450 limit.

| Item | Cost |
| --- | --- |
| 5 PCBs, 4 layers, ENIG, filled and capped vias | $156.77 |
| Turnkey assembly, top side | $88.00 |
| Parts for 5 boards | $129.35 |
| DHL shipping | $31.52 |
| **Total** | **$405.64** |

The order is on your PCBWay account, and PCBWay emails the tracking link when the boards ship. These are first-article boards, so expect to find problems on them. The bring-up notes in \`docs/assembly.md\` list what to check first.`)
	]
};

const devboard: DemoThread = {
	id: 'rp2350',
	title: 'RP2350 dev board from spec to order',
	model: 'gpt-6.1-sol',
	effort: 'medium',
	minutesAgo: 8,
	turns: [design, firmware, order]
};

export const threads: DemoThread[] = [devboard, radio, powerReview];
