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

	const [font, lockup, watch] = await Promise.all([
		readFile(
			join(
				process.cwd(),
				'node_modules/@fontsource/geist-serif/files/geist-serif-latin-400-normal.woff'
			)
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		sharp(join(assets, 'og-watch.webp')).png().toBuffer()
	]);

	const logo = Buffer.from(lockup.replace('currentColor', INK).replace('#8cc0e7', '#fff')).toString(
		'base64'
	);

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				flexDirection: 'column',
				width: '100%',
				height: '100%',
				padding: '52px 60px',
				backgroundImage: 'linear-gradient(#6fb0e2, #d6e9f7)',
				color: INK,
				fontFamily: 'Geist Serif'
			}}
		>
			<img
				src={`data:image/png;base64,${watch.toString('base64')}`}
				width={OG_IMAGE_WIDTH}
				height={OG_IMAGE_HEIGHT}
				style={{ position: 'absolute', left: 0, top: 0 }}
			/>
			<img
				src={`data:image/svg+xml;base64,${logo}`}
				height={48}
				style={{ alignSelf: 'flex-start' }}
			/>
			<div
				style={{
					width: 580,
					marginTop: 28,
					fontSize: 74,
					letterSpacing: '-0.03em',
					lineHeight: 1
				}}
			>
				{TAGLINE}.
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
