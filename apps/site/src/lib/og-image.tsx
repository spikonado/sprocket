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

	const [font, mark, arm] = await Promise.all([
		readFile(
			join(
				process.cwd(),
				'node_modules/@fontsource/geist-serif/files/geist-serif-latin-400-normal.woff'
			)
		),
		readFile(join(assets, 'logo.svg'), 'utf8'),
		sharp(join(assets, 'og-arm.webp')).png().toBuffer()
	]);

	const logo = Buffer.from(mark.replace('#8cc0e7', '#fff')).toString('base64');

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				alignItems: 'flex-end',
				justifyContent: 'space-between',
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				padding: '0 146px 40px 118px',
				color: INK,
				fontFamily: 'Geist Serif'
			}}
		>
			<img
				src={`data:image/png;base64,${arm.toString('base64')}`}
				width={OG_IMAGE_WIDTH}
				height={OG_IMAGE_HEIGHT}
				style={{ position: 'absolute', left: 0, top: 0 }}
			/>
			<div
				style={{ position: 'relative', fontSize: 42, letterSpacing: '-0.02em', lineHeight: 1.2 }}
			>
				{TAGLINE}.
			</div>
			<img
				src={`data:image/svg+xml;base64,${logo}`}
				width={60}
				height={60}
				style={{ position: 'relative' }}
			/>
		</div>,
		{
			width: OG_IMAGE_WIDTH,
			height: OG_IMAGE_HEIGHT,
			fonts: [{ name: 'Geist Serif', data: font, weight: 400 }]
		}
	);

	return sharp(Buffer.from(svg)).png().toBuffer();
}
