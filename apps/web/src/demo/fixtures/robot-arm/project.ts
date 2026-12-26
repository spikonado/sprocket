import { demoProject } from '../demo-project';
import { image, prompt, say, think, tool, work } from '../rows';
import type { DemoThread } from '../types';
import wiring from './assets/arm.wiring.json?raw';
import model from './assets/arm.glb?url';
import concept from './assets/concept.webp?url';
import front from './assets/front.webp?url';
import prototype from './assets/prototype.webp?url';
import rear from './assets/rear.webp?url';

const MODEL = 'cad/arm.glb';

const BOM = `# Prototype BOM

US dollars for one arm, one camera and three tools. Estimates exclude taxes and shipping.

| Group | USD | Scope |
| --- | ---: | --- |
| Electrical | 556.32 | Eight 12 V servos, ELP camera, supply, switch, adapter and cables |
| Spring balancer | 106.40 | 0.5–1.5 kg, adjustable, 0.5 m stroke |
| Supporting hardware | 65 | Trolley, safety attachment and links |
| Filament | 60 | Warm white and charcoal PETG, plus orange |
| Joint and base hardware | 55 | Fasteners, pin, keeper and camera pads |
| Gripper hardware | 65 | Guides, bushings, rollers and fasteners |
| Passive tools | 16 | Pen refill, bit and set screws |
| **Total** | **923.72** | |
`;

const thread: DemoThread = {
	id: 'robot-arm',
	title: 'Seven-axis robot arm for LeRobot',
	model: 'gpt-6.3-astra',
	effort: 'medium',
	minutesAgo: 2,
	result: { file: MODEL },
	turns: [
		{
			steps: [
				prompt(
					'Create a custom robot arm that has swappable end-effectors and can be used with the LeRobot framework'
				),
				work(
					tool(
						'web_search',
						'open source 7 dof arm desktop 3d printed DYNAMIXEL 7dof low cost OpenArm CAD BOM'
					),
					tool('ask_question', 'What should the arm do, and where will you use it?'),
					think(
						'Planning the arm',
						"Seven axes, so it can keep a tool in place while the elbow moves around obstacles. The SO-101's gripper has one moving finger, so this one gets two that close together. Every tool shares one wrist interface."
					),
					tool('read_skill', '$designing-cad'),
					tool('apply_patch', 'cad/build.py'),
					tool('exec_cmd', 'python cad/build.py'),
					tool('exec_cmd', "solidcraft-cli exec --in cad/arm.json inspect.interference '{}'")
				),
				say(`Here is the first concept: seven joints, a gripper with two fingers that move together, and one wrist interface for every tool.

${image('First concept of the arm, with simple blocks for each joint', concept)}

These are placeholder shapes. Next I'd choose the motors and turn them into parts you can print.`)
			]
		},
		{
			steps: [
				prompt(
					'go ahead, if needed, I am fine with going over the budget. Complete the robot arm design and only then come back to me, you can skip the firmware.'
				),
				work(
					tool('read_skill', '$selecting-hardware-parts'),
					tool('spawn_subagent', 'Design the self-centering gripper around one servo'),
					tool('spawn_subagent', 'Design the wrist joints and the camera mount'),
					tool('spawn_subagent', 'Design the wiring harness and the electrical BOM'),
					think(
						'Checking the shoulder',
						'The arm exceeds the shoulder servo’s rated torque when it is held out straight. A spring balancer above the bench can carry part of the weight, so the same servo works at every joint.'
					),
					tool('poll_subagent', 'Gripper, wrist and wiring'),
					tool('exec_cmd', 'python cad/build.py && python cad/wrist.py && python cad/parallel.py'),
					tool('bind_artifact', 'wiring.wiring.json'),
					tool('bind_artifact', 'BOM.md')
				),
				say(`The full design is done, with real servo geometry, fasteners and printable parts.

${image('Working prototype design with exposed brackets and servos', prototype)}

| | |
| --- | --- |
| Axes | 7, plus the gripper |
| Motors | 8 × Feetech STS3215, 12 V |
| Reach | 415 mm to the tool mount |
| Gripper | Opens 0–60 mm, both fingers together |
| Camera | On the wrist, and it stays put when you swap tools |

artifact:wiring

artifact:bom`)
			]
		},
		{
			steps: [
				prompt(
					"The arm doesn't look ready or visually appealing, fix that, finish the CAD design properly"
				),
				work(
					think(
						'Reworking the housings',
						'The last model left the servo brackets, cable clearances and rough link shapes exposed. I will rebuild the printed parts with rounded housings, a lower base and one light and charcoal finish, then check them against the moving assembly.'
					),
					tool('apply_patch', 'cad/links.py\ncad/wrist.py\ncad/parallel.py'),
					tool('exec_cmd', 'python cad/build.py && python cad/poses.py'),
					tool('exec_cmd', 'blender -b -P studio_vla.py -- cad/preview.glb cad/arm.png 1600 22'),
					tool('parse_file', 'cad/arm.png')
				),
				say(`I redesigned the housings, joints and gripper. The new shapes are part of the printable CAD.

${image('Redesigned arm with warm white housings and orange joint accents', front)}

- Rounded servo housings with recessed screws and vents
- A round base that hides the mounting hardware
- A slimmer gripper with rounded fingers`)
			]
		},
		{
			steps: [
				prompt('Did you accidentally cover only one side of the arm or is it intentional?'),
				work(
					think(
						'Looking at the back',
						'I left clearance around the moving servo horns on purpose, but far too much of that side is exposed. It needs matching covers that turn with the joints.'
					),
					tool('apply_patch', 'cad/links.py\ncad/wrist.py\ncad/parallel.py'),
					tool('exec_cmd', 'python cad/build.py && python cad/wrist.py && python cad/poses.py'),
					tool('exec_cmd', 'blender -b -P studio_vla.py -- cad/preview.glb rear.png 840 5 rear'),
					tool('parse_file', 'rear.png')
				),
				say(`The clearance was intentional, but I left too much of that side exposed. It now has housings on both sides.

${image('Rear of the arm with matching white covers and charcoal hub caps', rear)}

| Check | Result |
| --- | --- |
| Full assembly | 185 solids, no interference |
| Arm movement | 6 poses passed |
| Wrist movement | 22 poses passed |
| Printable parts | 34 watertight meshes |
| Estimated cost | $923.72 |

![Finished seven-axis arm](${MODEL})

Nothing has been printed yet. The fit and the movement still need testing on hardware.`)
			]
		}
	]
};

export const DEFAULT_THREAD_ID = thread.id;

export const robotArm = demoProject({
	name: 'robot-arm',
	files: {
		'README.md':
			'# Seven-axis desktop arm for LeRobot\n\nEight 12 V Feetech serial servos: seven position the tool and the eighth opens both fingers equally. The camera stays on the wrist when the tool changes.\n\n**Not tested on hardware.** The arm needs its spring balancer, because it exceeds rated torque when held out straight.\n',
		'BOM.md': BOM,
		'wiring.wiring.json': wiring
	},
	models: { [MODEL]: model },
	artifacts: [
		{ key: 'wiring', title: 'arm.wiring.json', path: 'wiring.wiring.json' },
		{ key: 'bom', title: 'arm-bom.md', path: 'BOM.md' }
	],
	threads: [thread]
});
