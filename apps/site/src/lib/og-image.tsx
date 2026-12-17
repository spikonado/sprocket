import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { SITE_URL } from '@/lib/seo';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

const TILE = 243;
const GAP = 16;

const PHOTOS = [
	{ name: 'watch-studio', width: TILE, height: TILE * 2 + GAP },
	{ name: 'robot-assembled', width: TILE, height: TILE },
	{ name: 'board-hero', width: TILE, height: TILE }
];

export async function renderOgImagePng() {
	const assets = join(process.cwd(), 'src/assets');

	const [font, lockup, ...photos] = await Promise.all([
		readFile(
			join(process.cwd(), 'node_modules/@fontsource/geist/files/geist-latin-600-normal.woff')
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		...PHOTOS.map(({ name, width, height }) =>
			sharp(join(assets, `${name}.webp`))
				.resize(width * 2, height * 2, {
					fit: name === 'watch-studio' ? 'cover' : 'contain',
					background: '#e3e8dd'
				})
				.png()
				.toBuffer()
		)
	]);

	const ink = '#171b26';
	const logo = Buffer.from(lockup.replace('currentColor', ink)).toString('base64');

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				alignItems: 'center',
				justifyContent: 'space-between',
				padding: 64,
				backgroundColor: '#f0f4eb',
				color: ink,
				fontFamily: 'Geist',
				fontWeight: 600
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
				<div style={{ fontSize: 64, letterSpacing: '-0.045em', lineHeight: 1.05 }}>
					The best AI agent for building real products.
				</div>
				<div style={{ fontSize: 26, color: '#2f5fc0' }}>{new URL(SITE_URL).host}</div>
			</div>
			<div
				style={{
					display: 'flex',
					flexDirection: 'column',
					flexWrap: 'wrap',
					width: TILE * 2 + GAP,
					height: TILE * 2 + GAP,
					gap: GAP
				}}
			>
				{photos.map((photo, index) => (
					<img
						key={PHOTOS[index].name}
						src={`data:image/png;base64,${photo.toString('base64')}`}
						width={PHOTOS[index].width}
						height={PHOTOS[index].height}
						style={{ borderRadius: 14, backgroundColor: '#e3e8dd' }}
					/>
				))}
			</div>
		</div>,
		{
			width: OG_IMAGE_WIDTH,
			height: OG_IMAGE_HEIGHT,
			fonts: [{ name: 'Geist', data: font, weight: 600 }]
		}
	);

	return sharp(Buffer.from(svg)).png().toBuffer();
}
