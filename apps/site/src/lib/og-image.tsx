import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { SITE_URL } from '@/lib/seo';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

const TILE = 243;
const PHOTOS = ['navisteer', 'variobot', 'rp2350', 'field'];

export async function renderOgImagePng() {
	const assets = join(process.cwd(), 'src/assets');

	const [font, lockup, ...photos] = await Promise.all([
		readFile(
			join(process.cwd(), 'node_modules/@fontsource/geist/files/geist-latin-600-normal.woff')
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		...PHOTOS.map((name) =>
			sharp(join(assets, `${name}.webp`))
				.resize(TILE * 2, TILE * 2, { fit: 'cover' })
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
					The open-source AI agent for hardware and software.
				</div>
				<div style={{ fontSize: 26, color: '#2f5fc0' }}>{new URL(SITE_URL).host}</div>
			</div>
			<div style={{ display: 'flex', flexWrap: 'wrap', width: TILE * 2 + 16, gap: 16 }}>
				{photos.map((photo, index) => (
					<img
						key={PHOTOS[index]}
						src={`data:image/png;base64,${photo.toString('base64')}`}
						width={TILE}
						height={TILE}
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
