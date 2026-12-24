import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { SITE_URL, TAGLINE } from '@/lib/seo';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

const INK = '#0b1d30';

const PROJECTS = [
	{ name: 'watch', left: 640, top: 190, size: 270 },
	{ name: 'robot-controller', left: 850, top: 30, size: 290 },
	{ name: 'variobot', left: 890, top: 330, size: 260 }
];

export async function renderOgImagePng() {
	const assets = join(process.cwd(), 'src/assets');

	const [font, lockup, ...projects] = await Promise.all([
		readFile(
			join(
				process.cwd(),
				'node_modules/@fontsource/geist-serif/files/geist-serif-latin-400-normal.woff'
			)
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		...PROJECTS.map(({ name, size }) =>
			sharp(join(assets, `storm/${name}.webp`))
				.resize(size, size, { fit: 'contain', background: 'transparent' })
				.png()
				.toBuffer()
		)
	]);

	const logo = Buffer.from(lockup.replace('currentColor', INK).replace('#8cc0e7', '#fff')).toString(
		'base64'
	);

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				padding: 64,
				backgroundImage: 'linear-gradient(#7db7e3, #cfe5f5)',
				color: INK,
				fontFamily: 'Geist Serif'
			}}
		>
			<div
				style={{
					display: 'flex',
					width: 560,
					height: 502,
					flexDirection: 'column',
					justifyContent: 'space-between'
				}}
			>
				<img
					src={`data:image/svg+xml;base64,${logo}`}
					height={52}
					style={{ alignSelf: 'flex-start' }}
				/>
				<div style={{ fontSize: 80, letterSpacing: '-0.03em', lineHeight: 1 }}>{TAGLINE}.</div>
				<div style={{ fontSize: 28 }}>{new URL(SITE_URL).host}</div>
			</div>
			{projects.map((project, index) => {
				const { name, left, top, size } = PROJECTS[index];

				return (
					<img
						key={name}
						src={`data:image/png;base64,${project.toString('base64')}`}
						width={size}
						height={size}
						style={{ position: 'absolute', left, top }}
					/>
				);
			})}
		</div>,
		{
			width: OG_IMAGE_WIDTH,
			height: OG_IMAGE_HEIGHT,
			fonts: [{ name: 'Geist Serif', data: font, weight: 400 }]
		}
	);

	return sharp(Buffer.from(svg)).png().toBuffer();
}
