import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { TAGLINE } from '@/lib/seo';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

const INK = '#0b1d30';

export async function renderOgImagePng() {
	const assets = join(process.cwd(), 'src/assets');

	const [font, lockup, app] = await Promise.all([
		readFile(
			join(
				process.cwd(),
				'node_modules/@fontsource/geist-serif/files/geist-serif-latin-400-normal.woff'
			)
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		sharp(join(assets, 'og-app.webp')).png().toBuffer()
	]);

	const logo = Buffer.from(lockup.replace('currentColor', INK).replace('#8cc0e7', '#fff')).toString(
		'base64'
	);

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				justifyContent: 'space-between',
				boxSizing: 'border-box',
				width: '100%',
				height: '100%',
				padding: '46px 60px',
				backgroundImage: 'linear-gradient(#6fb0e2, #b9daf2)',
				color: INK,
				fontFamily: 'Geist Serif'
			}}
		>
			<div style={{ width: 700, fontSize: 70, letterSpacing: '-0.035em', lineHeight: 1 }}>
				{TAGLINE}.
			</div>
			<img src={`data:image/svg+xml;base64,${logo}`} height={50} style={{ marginTop: 10 }} />
			<div
				style={{
					display: 'flex',
					position: 'absolute',
					left: 60,
					top: 222,
					width: 1080,
					height: 440,
					overflow: 'hidden',
					borderRadius: 18,
					boxShadow: '0 20px 60px rgba(11, 29, 48, 0.4)'
				}}
			>
				<img src={`data:image/png;base64,${app.toString('base64')}`} width={1080} height={465} />
			</div>
		</div>,
		{
			width: OG_IMAGE_WIDTH,
			height: OG_IMAGE_HEIGHT,
			fonts: [{ name: 'Geist Serif', data: font, weight: 400 }]
		}
	);

	return sharp(Buffer.from(svg)).png().toBuffer();
}
