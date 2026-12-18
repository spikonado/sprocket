import sides from '@/assets/board-both-sides.webp';
import board from '@/assets/board-hero.webp';
import layers from '@/assets/board-layers.webp';
import driver from '@/assets/dynamixel.webp';
import course from '@/assets/rcj.webp';
import simulation from '@/assets/rcj.mp4';
import robot from '@/assets/robot-assembled.webp';
import controller from '@/assets/robot-controller.webp';
import lidar from '@/assets/robot-lidar.webp';
import wheels from '@/assets/robot-mobility.webp';
import power from '@/assets/robot-power.webp';
import chassis from '@/assets/soccer-chassis.webp';
import match from '@/assets/soccer.mp4';
import soccer from '@/assets/soccer.webp';
import uecg from '@/assets/uecg.webp';
import inside from '@/assets/watch-inside.webp';
import mainboard from '@/assets/watch-mainboard.webp';
import routing from '@/assets/watch-routing.webp';
import watch from '@/assets/watch-studio.webp';

const amronos = { name: '@amronos', href: 'https://github.com/Amronos' };
const daksh = { name: '@kermitsgonnakermicide', href: 'https://github.com/kermitsgonnakermicide' };
const ishaan = { name: '@TTF-fog', href: 'https://github.com/TTF-fog' };

export type Project = {
	name: string;
	description: string;
	creator: { name: string; href: string };
	href?: string;
	views: { image: ImageMetadata; label: string; video?: string; motion?: 'inspect' | 'traces' }[];
};

export const projects: Project[] = [
	{
		name: 'VarioBot',
		description: 'A modular ROS 2 robot that can drive sideways on four Mecanum wheels.',
		creator: amronos,
		href: 'https://github.com/spikonado/variobot',
		views: [
			{ image: robot, label: 'Assembled robot' },
			{ image: lidar, label: 'LiDAR tray' },
			{ image: power, label: 'Battery tray' },
			{ image: controller, label: 'Controller' },
			{ image: wheels, label: 'Drivetrain' }
		]
	},
	{
		name: 'uECG',
		description:
			'A tiny board that sends ECG readings wirelessly. It measures just 18.92 × 18.60 mm.',
		creator: ishaan,
		href: `${ishaan.href}/uECG`,
		views: [{ image: uecg, label: 'Wireless ECG board' }]
	},
	{
		name: 'CyberKickers soccer robot',
		description: 'Four omni wheels let the robot move sideways while it faces the ball.',
		creator: { name: '@cyberkickers', href: 'https://www.instagram.com/cyberkickers/' },
		views: [
			{ image: soccer, video: match, label: 'On the field' },
			{ image: chassis, label: 'Four-wheel chassis' }
		]
	},
	{
		name: 'Meridian One',
		description:
			'A smartwatch concept with a camera in the crown and muscle sensors in the knit band.',
		creator: amronos,
		views: [
			{ image: watch, label: 'Studio render' },
			{ image: inside, label: 'Under the display' },
			{ image: mainboard, label: 'ESP32-S3 mainboard' },
			{ image: routing, label: 'Board routing' }
		]
	},
	{
		name: 'RCJ Line Studio',
		description:
			'A desktop simulator for testing Python robot controllers on RoboCupJunior Rescue Line courses.',
		creator: daksh,
		href: `${daksh.href}/rcj-line-sim`,
		views: [{ image: course, video: simulation, label: 'Simulated course' }]
	},
	{
		name: 'RP2350 dev board',
		description:
			'A four-layer board with Wi-Fi, Bluetooth LE, LiPo charging, 8 MB of PSRAM and microSD storage.',
		creator: { name: 'Claude Opus 5.5 on PCBBench', href: 'https://pcb-bench.vercel.app' },
		href: 'https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5',
		views: [
			{ image: board, label: 'Component side' },
			{ image: sides, label: 'Front and back' },
			{ image: layers, label: 'Copper routing', motion: 'traces' }
		]
	},
	{
		name: 'DYNAMIXEL driver',
		description: 'A custom driver board for controlling DYNAMIXEL servos in a robot.',
		creator: daksh,
		views: [{ image: driver, label: 'Servo driver', motion: 'inspect' }]
	}
];
