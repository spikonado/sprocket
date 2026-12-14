import fieldBoard from '@/assets/field-board.webp';
import field from '@/assets/field.webp';
import navisteerModel from '@/assets/navisteer-model.webp';
import navisteer from '@/assets/navisteer.webp';
import rp2350Top from '@/assets/rp2350-top.webp';
import rp2350 from '@/assets/rp2350.webp';
import variobotExploded from '@/assets/variobot-exploded.webp';
import variobot from '@/assets/variobot.webp';

const aarav = { name: 'Aarav Gupta', href: 'https://github.com/Amronos' };

export const projects = [
	{
		description:
			'A wheeled cane that turns its front wheel to guide the person pushing it. LiDAR route planning runs in simulation so far.',
		images: [
			{
				image: navisteer,
				alt: 'Navisteer prototype with a handle, a LiDAR on top and a large front wheel'
			},
			{ image: navisteerModel, alt: 'Navisteer robot model in RViz' }
		],
		creator: aarav
	},
	{
		description:
			'Modular robotic platform with swappable mobility systems, sensors, and robotic arms.',
		images: [
			{
				image: variobot,
				alt: 'VarioBot render with a white top plate above a stack of blue trays'
			},
			{ image: variobotExploded, alt: 'Exploded view of the VarioBot trays and electronics' }
		],
		href: 'https://github.com/spikonado/variobot',
		creator: { name: 'Spikonado', href: 'https://spikonado.com' }
	},
	{
		description:
			'RP2350 development board with Wi-Fi, Bluetooth LE, LiPo charging, PSRAM and a microSD slot.',
		images: [
			{ image: rp2350, alt: 'Render of the RP2350 board with a USB-C port and a microSD slot' },
			{ image: rp2350Top, alt: 'Top view of the RP2350 board layout' }
		],
		href: 'https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5',
		creator: { name: 'Claude Opus 5.5 on PCBBench', href: 'https://pcb-bench.vercel.app' }
	},
	{
		description:
			'A traditional-looking watch whose display switches between an analog face and smart features. It has a camera facing your fingers, a microphone, a speaker and a neural band that reads hand gestures.',
		images: [
			{ image: field, alt: 'Render of a graphite watch concept with a white dial and a knit band' },
			{ image: fieldBoard, alt: 'Round test board for the watch with a camera connector' }
		],
		creator: aarav
	}
];
