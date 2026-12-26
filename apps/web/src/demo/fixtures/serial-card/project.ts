import { demoProject } from '../demo-project';
import { image, prompt, say, think, tool, work } from '../rows';
import type { DemoThread } from '../types';
import firstCut from './assets/first-cut.webp?url';
import film from './assets/serial-card.mp4?url';

const FILM = `${image('Serial card promo', film)}

| Time | What happens |
| --- | --- |
| 0-6 s | Light runs through the bare traces, then the parts land |
| 6-14 s | The connectors slot in, the board flips to show its pinout and the case closes |
| 14-21 s | The card clicks into the laptop, then the wires plug in |
| 21-26 s | A sensor plugs in and the laptop reports \`0x76 1 found\` |
| 26-30 s | Closing shot with the title |

The card comes from its KiCad board and case files. It has not been built yet.

Laptop model by Framework Computer, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
`;

const thread: DemoThread = {
	id: 'serial-card',
	title: 'Promo film for the serial card',
	model: 'claude-opus-5-6',
	effort: 'medium',
	minutesAgo: 18,
	result: { artifact: 'film' },
	turns: [
		{
			steps: [
				prompt(
					'Create a nice video for the serial card for me to post about the card on Reddit and X.\n\nNicely animate it and everything, make it under 15s, less text, more visual, make it really really good'
				),
				work(
					think(
						'Planning the film',
						'The project has the full board, connector models and case, so I can animate the real design instead of a mock-up. Framework publishes its laptop CAD under CC BY 4.0, with expansion cards seated in their bays, so the card can dock in the exact position.'
					),
					tool('read_skill', '$creating-with-blender'),
					tool('web_search', 'Framework Laptop 13 CAD STEP GitHub expansion card bay dimensions'),
					tool(
						'exec_cmd',
						'kicad-cli pcb export glb --subst-models -o promo/build/board.glb serial-card.kicad_pcb'
					),
					tool('apply_patch', 'promo/kit.py\npromo/studio.py\npromo/laptop.py\npromo/sound.py'),
					tool('exec_cmd', 'blender -b -P promo/studio.py -- preview'),
					tool('parse_file', 'promo/build/c1.png'),
					tool(
						'exec_cmd',
						'python promo/sound.py && ffmpeg -i promo/build/audio.wav -af ebur128 -f null -'
					),
					tool('exec_cmd', 'bash promo/make.sh'),
					think(
						'Checking for glitches',
						"Stills can't show a one-frame glitch, so I'll scan the encoded file for spikes in frame-to-frame change and check that the sound hits match the picture."
					),
					tool('exec_cmd', 'python chk.py serial-card-promo.mp4')
				),
				say(`The video is done: 14 seconds, 1080×1080, 30 fps, with sound.

${image('Frame from the first cut, with an orange case in a silver laptop', firstCut)}

The card is animated from your KiCad board and case files, and the laptop is Framework's official CAD.

Before you post:

- **Say it's a render.** The board hasn't been built, and the video looks real enough that people will assume it has.
- **Credit Framework.** Their laptop CAD is CC BY 4.0.
- **Listen once.** The sound lines up with the action, but I can't hear it.`)
			]
		},
		{
			steps: [
				prompt(
					"I like the direction you are going for, it's really good. Use another colour for the board though, perhaps also for its enclosure, make the video 30s long."
				),
				work(
					think(
						'Planning the longer cut',
						'Stretching these scenes would only slow them down, so the extra time needs new ones. I will test colour pairs on real frames first.'
					),
					tool('exec_cmd', 'blender -b -P promo/kit.py'),
					tool('parse_file', 'promo/build/pal.png'),
					tool('apply_patch', 'promo/studio.py\npromo/laptop.py\npromo/finish.py\npromo/sound.py'),
					tool('exec_cmd', 'bash promo/make.sh')
				),
				say(`The 30-second version is ready, with a purple board in a mint-green case.

I filled the extra time with new scenes: a close-up of light running through the bare traces, a flip that shows the pinout on the back, a sensor plugging in, and a closing shot with the title. The soundtrack is rebuilt for the new length.`)
			]
		},
		{
			steps: [
				prompt(`This is really good. You just need to do two things:

1. Change the colour combinations again (for the enclosure and pcb), this colour combination isn't good, use a better one.
2. When the expansion card comes towards the laptop, it comes from the above and hits/intersects with the laptop`),
				work(
					tool('parse_file', 'promo/build/dock.png'),
					think(
						'Finding the collision',
						"The USB plug cuts into the laptop's side above the slot for about half a second. The card should come in from the side at slot height, straighten while it is still clear, then slide in."
					),
					tool('apply_patch', 'promo/laptop.py'),
					tool('exec_cmd', 'blender -b -P promo/studio.py'),
					tool('exec_cmd', 'bash promo/make.sh')
				),
				say(`Both fixes are in, and the 30-second video is re-rendered.

${image('Serial card promo', film)}

1. **Colours:** the board is now navy and the case sky blue. The light in the traces and cable is blue to match.
2. **Card hitting the laptop:** you were right. The card now comes in from the side at slot height, then slides straight in.

I checked the new path against the laptop model frame by frame. Nothing touches until the card is seated.`)
			]
		}
	]
};

export const serialCard = demoProject({
	name: 'serial-card',
	files: {
		'README.md':
			'# Serial card\n\nA Framework expansion card for testing sensors: a Qwiic connector and a 7-pin SPI and UART socket, with its own microcontroller.\n\nThe card has not been built, and the firmware only scans I2C so far. The design is on [GitHub](https://github.com/Amronos/framework-expansion-cards).\n',
		'promo/film.md': FILM
	},
	artifacts: [{ key: 'film', title: 'serial-card-promo.md', path: 'promo/film.md' }],
	threads: [thread]
});
