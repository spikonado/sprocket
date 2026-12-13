import rp2350Top from '@/assets/board.webp';
import watch from '@/assets/field.webp';
import fitBoard from '@/assets/fitboard.webp';
import rp2350 from '@/assets/pcbbench.webp';
import trays from '@/assets/trays.webp';
import variobot from '@/assets/variobot.webp';

export const projects = [
	{
		slug: 'field',
		name: 'FIELD watch',
		title: 'A watch crown that turns around a camera window',
		description:
			'The 44 mm FIELD watch concept has a fixed camera window inside a rotating crown and 17 contacts in its knit band.',
		image: watch,
		alt: 'Graphite FIELD watch with a white dial and a camera window in the crown',
		sections: [
			{
				heading: 'How the window stays still',
				body: 'In SolidCraft, Sprocket modeled a knurled ring that turns around a fixed camera barrel. A flange holds the ring in place. As the ring turns, it clears the flange by just 0.07 mm. A prototype will show whether the ring still turns freely after finishing.'
			},
			{
				heading: 'Fitting the board inside the case',
				body: 'Sprocket imported the KiCad board outline into the assembly to check the positions of the mounting holes, side switch and camera connector. The round board is for testing fit. The homepage illustration shows what a fully populated board might look like.'
			},
			{
				heading: 'Parts for the first fit tests',
				body: 'The design includes 11 trial parts, a jig to position the camera and gauges for three band sizes. The dial is artwork. The ESP32-S3 controller, audio circuits and power supply are separate bench designs that still need to fit together inside the watch.'
			}
		],
		detail: {
			image: fitBoard,
			alt: 'Round PCB with a switch on the left edge and a 24-pin connector on the right',
			caption:
				'The KiCad board checks the fit of the switch and camera connector before the electronics go in.'
		},
		links: [{ label: 'Read the hardware design guide', href: '/docs/use/hardware' }]
	},
	{
		slug: 'variobot',
		name: 'VarioBot',
		title: 'Redesigning a modular robot for easier repairs',
		description:
			'The chassis separates the drive, controller, battery and LiDAR so builders can service one module at a time.',
		image: variobot,
		alt: 'VarioBot with a circular white roof above a stack of blue trays',
		sections: [
			{
				heading: 'Motor access from below',
				body: 'The motor clamp screws go in from below, so a builder can remove a motor without reaching inside the base to hold a nut. Sprocket modeled the clamps, threaded inserts and openings for encoder cables in SolidCraft.'
			},
			{
				heading: 'Gearbox clearance',
				body: 'A simplified model with 155 bodies showed no overlaps. In the detailed model, the gearbox plate overlapped a clamp. The review also flagged a spot where a USB plug might not fit.'
			},
			{
				heading: 'Printing and assembly',
				body: 'Sprocket generated printable 3MF files and wrote instructions for assembling one corner first. The CAD files, build scripts, parts list and instructions are public. Builders still need to check the fit of the printed parts and test the cable routing under load.'
			}
		],
		detail: {
			image: trays,
			alt: 'Exploded view of the VarioBot chassis showing the posts between trays',
			caption: 'From top to bottom: roof, LiDAR deck, battery, controller and drive base.'
		},
		links: [
			{
				label: 'Review the redesign on GitHub',
				href: 'https://github.com/spikonado/variobot/pull/123'
			},
			{
				label: 'View the CAD files',
				href: 'https://github.com/spikonado/variobot/tree/f9392653f0b1f54e3c6eaf3e64b746f1690bd4b1/assembly/solidcraft'
			}
		]
	},
	{
		slug: 'pcbbench',
		name: 'PCBBench',
		title: 'From a written spec to an RP2350 board',
		description:
			'Each AI agent gets the same board specification. You can compare the KiCad files and see how each design scored.',
		image: rp2350,
		alt: 'RP2350 development board with a USB-C port and a microSD slot at one end',
		sections: [
			{
				heading: 'Board requirements',
				body: 'The RP2350 board needs USB-C, wireless connectivity, battery charging, PSRAM and a microSD slot. Each agent must submit schematics, a routed PCB and the files a manufacturer needs to make the board.'
			},
			{
				heading: 'How Sprocket scored',
				body: 'Sprocket with Opus 5.5 scored 81.2 out of 100, including 20 out of 20 for orderability. The review flagged routing issues to fix before fabrication. You can inspect the KiCad project, fabrication files and individual copper layers.'
			},
			{
				heading: 'What the score measures',
				body: 'We scored this design using our own PCBBench rubric. The score does not tell you whether a physical board will power on, pass electrical tests or meet radio requirements.'
			}
		],
		detail: {
			image: rp2350Top,
			alt: 'Wireless module above the RP2350 chip, with a row of plated holes along each edge',
			caption: 'Component side of the RP2350 board Sprocket designed with Opus 5.5.'
		},
		links: [
			{
				label: 'See the score breakdown',
				href: 'https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5'
			},
			{
				label: 'View the submission on GitHub',
				href: 'https://github.com/Amronos/pcbbench/tree/main/runs/rp2350-devboard/sprocket--opus-5.5'
			}
		]
	}
];
