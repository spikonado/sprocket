import { demoProject } from '../demo-project';
import { image, prompt, say, think, tool, work } from '../rows';
import type { DemoThread, DemoTurn } from '../types';
import exploded from './assets/field-exploded.webp?url';
import hero from './assets/field-hero.webp?url';
import section from './assets/field-section.webp?url';
import caseModel from './assets/field.3mf?url';

const CASE = 'mechanical/Meridian.sc';
const MODEL = 'mechanical/field.3mf';
const REPORT = 'mechanical/fit-report.md';

const BUILD = `python mechanical/fit.py | solidcraft-cli run - --save ${CASE} --out mechanical/Meridian.step --quiet --param-check strict`;

const INTERFERENCE = `solidcraft-cli exec --in ${CASE} inspect.interference '{}'`;

const FITBOARD_TASK =
	'Build a passive 0.8 mm, 2-layer round fit board in electronics/fitboard/. Keep Edge.Cuts and the four Ø1.5 mm holes identical to electronics/outline. Place the Omron B3U-3000P at (-17.25, 1.5) and the Hirose FH12-24S-0.5SH(55) at (7.75, 0), both rotated +90°, with a probe land for each of the 24 FPC contacts. Export a STEP with the part models and report ERC, DRC and anything the 3D model shows that the 2D checks miss.';

const RENDER_TASK =
	'Write mechanical/studio.py to render mechanical/Meridian.step in Blender: graphite case, ivory dial with a teal seconds hand, black knit band, neutral studio background. Square, 2100 px, Cycles. It must rerun headless from the command line. Save to mechanical/renders/field.png.';

const FIT_REPORT = `# FIELD case fit report

Fit model only. Nothing here has been machined, printed or assembled. The checks cover geometry at nominal size, not tolerances, wear, sealing or assembly force.

## Assembly

123 bodies from 11 STEP parts. Every sketch is fully constrained (21 sketches, 0 degrees of freedom). The stack from the wrist up is 16.25 mm.

| Layer | Thickness (mm) | Notes |
| --- | --- | --- |
| Knit band | 1.6 | 16 sensing pads and 1 REF pad face the wrist |
| Liner | 0.2 | Insulates the back from the pad leads |
| Back | 2.4 | Faceted, 44 mm across flats, lace eyes for the band |
| Hull | 10.3 | Ø39.6 mm well, four M1.2 posts, holds the 0.8 mm fit board |
| Bezel | 1.75 | Ø36.9 mm aperture, Ø38.1 mm crystal seat |

The crystal is Ø37.8 × 0.8 mm, with 0.15 mm radial clearance in its seat.

## Part models

| Part | Model | Replaced |
| --- | --- | --- |
| Camera FPC connector | Hirose FH12-24S-0.5SH(55) | 6 × 18 mm box |
| Side switch | Omron B3U-3000P | 3 × 2.5 mm box |
| Camera barrel | Ø7 mm barrel, Ø8.15 mm flange, trim ring | Ø8 mm cylinder |
| Microphone | TDK ICS-43434 | Not in \`field.3mf\`, see below |

## Checks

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

## Changes in this pass

- The 8 mm camera head sat 0.25 mm inside the bezel's space. The lens axis moved down to z = 6.75 mm.
- The camera barrel had no stop, so its depth depended on how hard it was pressed in. It now seats on a 0.22 mm shoulder at x = 22 mm.

## Open risks

- The crown turns freely only if the barrel is concentric within about 0.07 mm. Check this first on any real case.
- The worst-case tolerance stack leaves 0.145 mm per guard side.
- The Ø6.50 mm spigot in its Ø6.56 mm socket leaves a 0.03 mm bond line.
- The B3U actuator clears the board edge by 0.009 mm, which leaves no room for the switch's own placement tolerance.
- SolidCraft could not mesh the ICS-43434 model, which uses a rational spline. It is in \`Meridian.step\` but missing from \`field.3mf\`.
- The AMOLED panel, camera module, cell and speaker are not modelled.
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
		say(`Every placeholder is now a real part model, and the 123 bodies have no interference.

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

![FIELD case, 123 bodies](${MODEL})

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
	title: 'Round fit board in KiCad',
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
					tool(
						'exec_cmd',
						'blender -b -t 6 --factory-startup -P mechanical/studio.py -- --samples 8 --out /tmp/field-preview.png'
					),
					tool('parse_file', '/tmp/field-preview.png'),
					think(
						'Reading the preview',
						'The dial reads well, but the bezel and the case are both near black and merge into one shape. The teal ring on the crown is in shadow, so the camera window, the point of the design, is hard to find. Lift the case to a lighter graphite and add a rim light from the right.'
					),
					tool('apply_patch', 'mechanical/studio.py'),
					tool(
						'exec_cmd',
						'blender -b -t 6 --factory-startup -P mechanical/studio.py -- --samples 24 --out mechanical/renders/field.png'
					),
					tool('parse_file', 'mechanical/renders/field.png')
				),
				say(`\`mechanical/renders/field.png\` is 2100 × 2100 px. Cycles at 24 samples, with a separate denoise pass on the reflections so the bezel indices stay sharp.

${image('FIELD studio render', hero)}

The case is a lighter graphite than the CAD colours, and a rim light from the right picks out the camera crown. Rerun it with \`blender -b -P mechanical/studio.py\`. \`--samples 8\` gives a preview in about 20 seconds.`)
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

It is now a closed knit ring, 24 mm wide and 1.6 mm thick, with a 180 mm inner perimeter: two 32 mm flats joined by semicircles. Both sides reach 36.06 mm from the case centre, and there is no tail or clasp. The 17 contact leads leave together at 12 o'clock through one 17.2 × 2.6 mm slot.

${image('Section through the case and band: crown on the right, side button on the left, contact pads under the band', section)}

A closed ring doesn't prove the electrodes face the skin, so I checked that too. All 16 sensing pads and the REF pad have their normals pointing at the wrist. The case still has no interference.

${image('Exploded view: crystal, bezel, hull with crown, fit board with the FH12 connector, back', exploded)}

The band has not been knitted or worn. Its stretch zone is 56 mm with no wires in it, but nobody has checked yet how a real knit stretches over the 17 leads.`)
	]
};

const renderTurn: DemoTurn = {
	chapter: 'render',
	steps: [
		prompt('Render a studio shot of it I can share.'),
		work(
			tool('spawn_subagent', RENDER_TASK),
			tool('poll_subagent', 'watch-render'),
			tool('parse_file', 'mechanical/renders/field.png')
		),
		say(`${image('FIELD studio render: graphite case, ivory dial, teal seconds hand and the camera crown on the right', hero)}

The render is \`mechanical/renders/field.png\`, 2100 × 2100 px. The dial is artwork on the crystal, not a display yet. Rerun it with \`blender -b -P mechanical/studio.py\`.`)
	]
};

const watch: DemoThread = {
	id: 'watch',
	title: 'FIELD watch from idea to fit model',
	model: 'gpt-6.3-astra',
	effort: 'high',
	minutesAgo: 2,
	turns: [caseTurn, bandTurn, renderTurn]
};

export const DEFAULT_THREAD_ID = watch.id;

export const fieldWatch = demoProject({
	name: 'field-watch',
	files: {
		'README.md': `# FIELD

A 44 mm field watch concept with a camera in the crown and one endless knit band that carries 16 muscle-sensing (sEMG) pads.

**Status:** concept. The case is a CAD fit model and the dial is render artwork. There is no working watch electronics. The boards in \`electronics/\` are bench and fit boards, and none has been built.

- \`mechanical/\`: SolidCraft case (\`Meridian.sc\`), STEP export, fit report and renders
- \`electronics/fitboard/\`: passive round board that proves the outline, switch and camera connector fit
- \`BOM.md\`: bench parts. Nothing has been ordered.
`,
		'BOM.md': `# Bench materials, rev A

Development hardware only. No parts ordered. The bench boards do not fit inside the watch.

| Qty | Part | MPN | Why |
| --- | --- | --- | --- |
| 1 | Round display, audio and IMU board | Waveshare ESP32-S3-Touch-LCD-1.46B | Bench stand-in for the watch face |
| 1 | Camera board | Seeed XIAO ESP32S3 Sense (113991115) | Bench camera. 15 mm thick, too thick for the case |
| 1 | Camera FPC connector | Hirose FH12-24S-0.5SH(55) | Fit board and camera cable |
| 1 | Side switch | Omron B3U-3000P | Teal pusher on the left side |
| 1 | Microphone | TDK ICS-43434 | End of life. Bench only |
| 1 | Class D amplifier | Maxim MAX98357AETE+T | Bench audio |
| 1 | 8-channel analog front end | TI ADS1298IPAG | sEMG band. Simulated only |
| 1 | Buck-boost converter | TI TPS63802DLAR | Bench power board |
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
