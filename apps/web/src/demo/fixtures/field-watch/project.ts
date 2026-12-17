import { demoProject } from '../demo-project';
import { image, prompt, say, think, tool, work } from '../rows';
import type { DemoThread, DemoTurn } from '../types';
import band from './assets/field-band.webp?url';
import exploded from './assets/field-exploded.webp?url';
import hero from './assets/field-hero.webp?url';
import mainboard from './assets/field-mainboard.webp?url';
import neural from './assets/field-neural.webp?url';
import section from './assets/field-section.webp?url';
import caseModel from './assets/field.3mf?url';

const CASE = 'mechanical/Meridian.sc';
const MODEL = 'mechanical/field.3mf';
const REPORT = 'mechanical/fit-report.md';

const BUILD = `python mechanical/fit.py | solidcraft-cli run - --save ${CASE} --out mechanical/Meridian.step --quiet --param-check strict`;

const INTERFERENCE = `solidcraft-cli exec --in ${CASE} inspect.interference '{}'`;

const FITBOARD_TASK =
	'Build a passive 0.8 mm, 2-layer round fit board in electronics/fitboard/. Keep Edge.Cuts and the four Ø1.5 mm holes identical to electronics/outline. Place the Omron B3U-3000P at (-17.25, 1.5) and the Hirose FH12-24S-0.5SH(55) at (7.75, 0), both rotated +90°, with a probe land for each of the 24 FPC contacts. Export a STEP with the part models and report ERC, DRC and anything the 3D model shows that the 2D checks miss.';

const STUDIO = 'blender -b -t 6 --factory-startup -P mechanical/studio.py';

const RENDER_TASK =
	'Render Meridian One in Blender with the Field face, the camera privacy plug in place and the knit band visible. Save a square 2100 px studio shot to mechanical/studio.png.';

const FIT_REPORT = `# Meridian One, Rev A fit report

Fit model only. Nothing here has been machined, printed or assembled. The checks cover geometry at nominal size, not tolerances, wear, sealing or assembly force.

## Populated assembly

The 44 mm case measures 16.60 mm from the back to the bezel. The 1.20 mm knit and 0.20 mm liner bring the total to 18.00 mm.

| From the dial to the wrist | Fit in CAD |
| --- | --- |
| Touch AMOLED | 0.10 mm nominal gap under the bezel lip |
| Case and controls | The crown turns around a fixed window with 0.07 mm clearance at the guard |
| Mainboard | Ø38.5 mm profile in a Ø39.6 mm well, populated on both sides |
| Tray | Inert pack for fit only. No qualified cell meets the power and size limits |
| Neural board | 20.6 × 29.6 mm above the case back, with the 17 band connections facing down |

${image('Section through the display, populated boards, tray and band', section)}

## Before fabrication

- Check the height of the U20 boost converter separately. Its body is missing from the STEP export.
- Confirm the camera tail and display socket with the suppliers. The cable paths in CAD do not establish contact pressure or bend life.
- Use simulated signals only. The neural link and wired service flex share J2. Disconnect the neural board before wired service.

## Earlier fit study

\`field.3mf\` preserves the 123-body case study with a passive board. These measurements describe that revision only.

| Check | Result |
| --- | --- |
| Interference, all 123 bodies | 0 clashes, 0 pairs skipped |
| Crown to each guard | 0.30 mm |
| Crown to barrel flange | 0.07 mm |
| Crown to hull | 0.08 mm |
| Screw stacks, hull to board to back | 4 of 4 on axis within 0.001 mm |
| Fit board outline against the case | Identical, 2175.79 mm² overlap |
| FH12 latch to hull notch, latch closed | 0.15 mm |
| B3U actuator past the board edge | 0.009 mm |

The 0.07 mm and 0.08 mm gaps are measured at one crown position. Together they are the crown's axial float, not two running clearances.

The early mesh omits the microphone and predates the populated boards, display and battery tray.
`;

const caseTurn: DemoTurn = {
	chapter: 'case',
	steps: [
		prompt(
			"I want to make a new kind of consumer device. It should look like a traditional watch, but the band is a neural band like Meta's, built into the strap. It needs a camera on the front facing along the fingers, a microphone and a speaker, and a display that switches between an analog face and a smartwatch face. Focus on the hardware: model the case with real parts and check that everything fits. The crown has to turn freely around the camera barrel."
		),
		work(
			think(
				'Planning the watch',
				"A 44 mm case with the camera in the crown at 3 o'clock, so the lens looks along the fingers. The neural band is sEMG pads knitted into one endless band. The case is a SolidCraft model built by `mechanical/fit.py`, and the board outline comes from KiCad so the case and a fit board agree on it. The fit board can run beside the case work, so it goes to a subagent."
			),
			tool('read_skill', '$designing-cad'),
			tool('lookup_parts', 'FH12-24S-0.5SH(55), B3U-3000P, ICS-43434, ADS1298IPAG'),
			tool('apply_patch', 'electronics/outline/build.py'),
			tool('exec_cmd', 'kicad-python electronics/outline/build.py'),
			tool('spawn_subagent', FITBOARD_TASK),
			tool('parse_file', 'https://omronfs.omron.com/en_US/ecb/products/pdf/en-b3u.pdf'),
			tool('scrape_url', 'https://www.hirose.com/en/product/series/FH12'),
			tool('apply_patch', 'mechanical/fit.py'),
			tool('exec_cmd', BUILD),
			tool('exec_cmd', INTERFERENCE),
			think(
				'Reading the interference report',
				"123 bodies, 1 clash, 0 pairs skipped. The real camera head is 8 mm across, so at the first lens height it reaches 0.25 mm into the bezel's space above z = 12.1 mm. Separately, the barrel has nothing to stop it, so its depth depends on whoever presses it in. Lower the lens axis to z = 6.75 mm and add a shoulder at x = 22 mm."
			),
			tool('apply_patch', 'mechanical/fit.py'),
			tool('exec_cmd', BUILD),
			tool('exec_cmd', INTERFERENCE),
			tool(
				'exec_cmd',
				`solidcraft-cli exec --in ${CASE} inspect.clearance '{"bodies":["Crown"],"against":["Guard 1","Guard -1","Camera guard","Hull","Window","Optical trim"],"nearest":6}'`
			),
			think(
				'Checking the crown',
				'No interference now. The crown clears each guard by 0.30 mm, the barrel flange by 0.07 mm and the hull by 0.08 mm. The last two are at one crown position, so together they are its axial float, not two running gaps. With worst-case tolerances, 0.145 mm is left per guard side. It turns at nominal size, but only if the barrel is concentric within about 0.07 mm.'
			),
			tool(
				'exec_cmd',
				`solidcraft-cli exec --in ${CASE} inspect.hole_stacks '{"bodies":["Hull","outline_PCB","Back"],"axis_tolerance":0.001}'`
			)
		),
		say(
			'The case builds with the real part models and has no interference. The crown clears its guards by 0.30 mm. Waiting on the fit board before I check it inside the case.'
		),
		work(
			tool('poll_subagent', 'watch-fitboard'),
			tool(
				'exec_cmd',
				'solidcraft-cli run mechanical/checks/board_in_case.py --in electronics/fitboard/fitboard.step --results'
			),
			think(
				'Checking the board in the case',
				"The fit board's outline overlaps the case's outline body by 2175.79 mm², which is the full area of both, so the two outlines are identical. With the latch closed, the FH12 clears its notch in the hull by 0.15 mm. The B3U actuator sits only 0.009 mm past the board's curved edge. That fits, but it leaves no margin for the switch's own placement tolerance."
			),
			tool('exec_cmd', `solidcraft-cli run mechanical/Meridian.step --out ${MODEL} --chord 0.15`),
			tool('apply_patch', REPORT),
			tool('bind_artifact', REPORT)
		),
		say(`The first fit study has 123 bodies, including the passive board. They clear one another at nominal dimensions.

| Check | Result |
| --- | --- |
| Interference | 0 clashes, 0 pairs skipped |
| Crown to guards | 0.30 mm each side |
| Crown axial float | 0.07 mm to the flange, 0.08 mm to the hull |
| Fit board outline | Identical to the case outline |
| FH12 latch to hull notch | 0.15 mm |

Two changes got it there:

- **Camera height.** The real camera head sat 0.25 mm inside the bezel's space, so the lens axis moved down to z = 6.75 mm.
- **Barrel stop.** The barrel had no stop, so its depth depended on assembly. It now seats on a 0.22 mm shoulder at x = 22 mm.

You can turn the case here:

![Early case study with the passive fit board](${MODEL})

artifact:fit-report

This is a fit model, not a product. It has no tolerances, wear or sealing, and nothing has been built. Two open risks:

- The crown only turns freely if the barrel is concentric within about 0.07 mm. Check that first on a real case.
- The B3U actuator clears the board edge by 0.009 mm. Moving the switch outward would give it margin, but the pusher's plunger would need rechecking.

The ICS-43434 microphone model uses a rational spline that SolidCraft couldn't mesh, so it is in the STEP but missing from \`field.3mf\`.`)
	]
};

const fitboard: DemoThread = {
	id: 'watch-fitboard',
	parentId: 'watch',
	title: 'First fit check with a passive board',
	model: 'gpt-6.1-sol',
	effort: 'medium',
	minutesAgo: 4,
	turns: [
		{
			steps: [
				prompt(FITBOARD_TASK),
				work(
					tool('read_skill', '$designing-pcbs'),
					tool(
						'exec_cmd',
						'kicad-cli pcb export dxf --layers Edge.Cuts -o /tmp/outline.dxf electronics/outline/outline.kicad_pcb'
					),
					tool('apply_patch', 'electronics/fitboard/build.py'),
					tool('exec_cmd', 'kicad-python electronics/fitboard/build.py'),
					tool(
						'exec_cmd',
						'kicad-cli sch erc --severity-all --format json -o /tmp/fitboard-erc.json electronics/fitboard/fitboard.kicad_sch'
					),
					tool(
						'exec_cmd',
						'kicad-cli pcb drc --refill-zones --schematic-parity --all-track-errors --severity-all --format json -o /tmp/fitboard-drc.json electronics/fitboard/fitboard.kicad_pcb'
					),
					tool(
						'exec_cmd',
						'kicad-cli pcb export step --subst-models --user-origin 100x100mm -o electronics/fitboard/fitboard.step electronics/fitboard/fitboard.kicad_pcb'
					),
					tool(
						'exec_cmd',
						'solidcraft-cli run /tmp/fh12_pads.py --in electronics/fitboard/fitboard.step --results'
					),
					think(
						'Reading the 3D check',
						"ERC, DRC and schematic parity are all 0, but the FH12's 3D model sits sideways across its pads. The footprint is right. The library model has the wrong rotation, and no 2D check can see that."
					),
					tool('scrape_url', 'https://www.hirose.com/en/product/p/CL0580-1255-6-55'),
					tool('apply_patch', 'electronics/fitboard/fitboard.kicad_pcb'),
					tool(
						'exec_cmd',
						'kicad-cli pcb export step --subst-models --user-origin 100x100mm -o electronics/fitboard/fitboard.step electronics/fitboard/fitboard.kicad_pcb'
					),
					tool(
						'exec_cmd',
						'solidcraft-cli run /tmp/fh12_pads.py --in electronics/fitboard/fitboard.step --results'
					),
					tool(
						'exec_cmd',
						'cmp electronics/outline/edge.gbr electronics/fitboard/gerbers/fitboard-Edge_Cuts.gbr'
					)
				),
				say(`The fit board is in \`electronics/fitboard/\`. ERC, DRC and schematic parity all report 0, and \`fitboard.step\` has the part models.

- Edge.Cuts and the four Ø1.5 mm holes are byte-identical to \`electronics/outline\`.
- The B3U-3000P is at (-17.25, 1.5) and the FH12-24S-0.5SH(55) at (7.75, 0), both at +90°.
- All 24 FPC contacts run straight to probe lands, so a camera cable can be checked with a meter.

The 3D check caught one thing the 2D checks can't. The library's FH12 model sat sideways across its pads. I swapped in Hirose's model and checked that all 24 solder faces and both anchors land on their pads.

The board is passive, so there is nothing to power up.`)
			]
		}
	]
};

const render: DemoThread = {
	id: 'watch-render',
	parentId: 'watch',
	title: 'Studio render in Blender',
	model: 'claude-opus-5-5',
	effort: 'medium',
	minutesAgo: 3,
	turns: [
		{
			steps: [
				prompt(RENDER_TASK),
				work(
					tool('read_skill', '$creating-with-blender'),
					tool('apply_patch', 'mechanical/studio.py'),
					tool('exec_cmd', `${STUDIO} -- preview`),
					tool('parse_file', '/tmp/studio-preview.png'),
					tool('exec_cmd', STUDIO),
					tool('parse_file', 'mechanical/studio.png')
				),
				say(`The square render is in \`mechanical/studio.png\`. The three-quarter view shows the privacy plug in the crown and the contacts inside the band.

${image('Meridian One with the Field dial and camera plug installed', hero)}

Run \`${STUDIO} -- preview\` for an eight-sample preview or omit \`-- preview\` for the full 24-sample render.`)
			]
		}
	]
};

const bandTurn: DemoTurn = {
	chapter: 'band',
	steps: [
		prompt('Why is the band uneven? It looks like a strap folded over itself, not a band.'),
		work(
			tool('exec_cmd', 'sed -n 1,120p mechanical/fit.py'),
			tool(
				'exec_cmd',
				`solidcraft-cli exec --in ${CASE} inspect.measure '{"from":"Band","to":"case_center","axis":"y","extent":true}'`
			),
			think(
				'Finding the cause',
				"The band is one long strap folded back 40 mm over itself at 6 o'clock. That puts two layers on one side and one on the other, which is why it looks uneven. A knit band should be a closed ring with no tail and no clasp."
			),
			tool('apply_patch', 'mechanical/fit.py'),
			tool('exec_cmd', BUILD),
			tool(
				'exec_cmd',
				`solidcraft-cli exec --in ${CASE} inspect.measure '{"from":"Band","to":"case_center","axis":"y","extent":true}'`
			),
			tool(
				'exec_cmd',
				`solidcraft-cli exec --in ${CASE} inspect.classify_points '{"bodies":["Contact *"],"reference":"wrist_axis"}'`
			),
			tool('exec_cmd', INTERFERENCE)
		),
		say(`It was uneven because it wasn't a band. The model was one strap folded back 40 mm over itself at 6 o'clock, so one side had two layers and the other had one.

I replaced the overlap with a continuous knit loop. On the relaxed 180 mm band, eight pairs of contacts sit 22.5 mm apart around the whole wrist, including the palm side. A separate reference makes 17 leads.

${image('Meridian Band flat pattern with eight contact pairs, a reference and seven elastic sections', band)}

All 17 contacts face inward in CAD. Seven elastic sections share the stretch. We still need a knit sample to check whether the leads have enough slack.`)
	]
};

const electronicsTurn: DemoTurn = {
	chapter: 'electronics',
	steps: [
		prompt(
			'Replace the fit board with the real electronics. Can you fit the mainboard and the eight-channel band electronics inside the watch and show me how they connect?'
		),
		work(
			tool('read_skill', '$designing-pcbs'),
			tool('apply_patch', 'electronics/meridian/meridian.kicad_pcb'),
			tool('apply_patch', 'electronics/neural/neural.kicad_pcb'),
			tool('apply_patch', 'electronics/link/link.kicad_pcb'),
			tool('exec_cmd', 'python electronics/check_product.py'),
			tool('parse_file', 'electronics/meridian/meridian.png')
		),
		say(`The passive board checked the switch and camera connector. Its replacement is a **38.5 mm, four-layer mainboard** with parts on both sides. I routed the ESP32-S3, motion sensor, charger, regulators and camera interface in KiCad.

${image('Populated Meridian mainboard with the ESP32-S3 module and flex connectors', mainboard)}`),
		work(
			tool('parse_file', 'electronics/neural/angle.png'),
			tool('exec_cmd', 'cd mechanical && python boards.py'),
			tool('apply_patch', 'mechanical/fit.py'),
			tool('exec_cmd', BUILD),
			tool('exec_cmd', 'cd mechanical && python check_fit.py && python views.py'),
			tool('parse_file', 'mechanical/section.png'),
			tool('apply_patch', REPORT)
		),
		say(`The **neural board sits under the battery tray**, with its contact pads facing the case back. A short flex brings the band's 17 leads to the board. One ADS1298 samples all eight pairs on the same clock.

${image('Eight-channel neural board with the ADS1298 and ten-position flex connector', neural)}

A second flex carries power and data to the mainboard. It plugs into the same socket as the wired service cable, so only one can be installed at a time.

${image('Meridian One layers from the bezel and display to the mainboard, battery tray, neural board and case back', exploded)}

The stack fits in **16.60 mm** from case back to bezel in CAD. The exploded view hides the band and wiring. The battery is a fit reference only. No suitable cell has been qualified, and the electronics have not been built or tested on a person.

artifact:fit-report`)
	]
};

const renderTurn: DemoTurn = {
	chapter: 'render',
	steps: [
		prompt('Render a studio shot of it I can share.'),
		work(
			tool('spawn_subagent', RENDER_TASK),
			tool('poll_subagent', 'watch-render'),
			tool('parse_file', 'mechanical/studio.png')
		),
		say(`${image('Meridian One with a graphite case, the ivory Field dial and a continuous knit band', hero)}

This is **Meridian One** with the Field face and the camera privacy plug installed. The dial is artwork, not running firmware. The 2100 × 2100 px render is in \`mechanical/studio.png\`.`)
	]
};

const watch: DemoThread = {
	id: 'watch',
	title: 'Meridian One watch with the Field face',
	model: 'gpt-6.3-astra',
	effort: 'high',
	minutesAgo: 2,
	turns: [caseTurn, bandTurn, electronicsTurn, renderTurn]
};

export const DEFAULT_THREAD_ID = watch.id;

export const fieldWatch = demoProject({
	name: 'field-watch',
	files: {
		'README.md': `# Meridian One, Rev A

Meridian One is a 44 mm watch design with a camera in the crown, a 466 × 466 touch AMOLED, motion sensing and two-way audio. Field is the analog face in the render. The Meridian Band carries eight pairs of muscle-sensing contacts and one reference.

**Off-body design only.** The boards are routed and fitted in CAD. Nothing has been built or worn. Use an inert pack for fit and simulated signals for electrical checks. Do not connect electrodes to a person.

- \`mechanical/fit-report.md\`: populated assembly and remaining fit checks
- \`mechanical/field.3mf\`: earlier case study with the passive fit board
- \`BOM.md\`: selected boards, cables and parts for Rev A
`,
		'BOM.md': `# Meridian One, Rev A: selected assemblies

Quantities for one off-body engineering sample. No live cell has been qualified.

| Qty | Assembly | Key parts |
| --- | --- | --- |
| 1 | Mainboard | ESP32-S3-MINI-1U-N4R2, LSM6DSL, BQ25185DLHR, TPS63802DLAR |
| 1 | Neural board | ADS1298IPAG, FH12-10S-0.5SH(55) |
| 1 | Meridian Band | 17 leads and a two-layer fanout flex |
| 1 each | Neural and service flexes | Share mainboard J2, one at a time |
| 1 | Voice board | ICS-43434, MAX98357AETE+T and a 32 Ω receiver |
| 1 | Touch display | 1.43 inch AMOLED and 20-to-31 contact flex |
| 1 | Camera | OV2640, custom tail and removable privacy plug |
`,
		[REPORT]: FIT_REPORT
	},
	models: { [MODEL]: caseModel },
	gitStatus: [
		{ path: 'mechanical/fit.py', status: 'modified' },
		{ path: REPORT, status: 'untracked' },
		{ path: MODEL, status: 'untracked' }
	],
	artifacts: [{ key: 'fit-report', title: 'fit-report.md', path: REPORT }],
	threads: [watch, fitboard, render]
});
