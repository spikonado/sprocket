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
		sharp(join(assets, 'watch-inside.webp')).png().toBuffer()
	]);

	const logo = Buffer.from(lockup.replace('currentColor', INK).replace('#8cc0e7', '#fff')).toString(
		'base64'
	);

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				flexDirection: 'column',
				justifyContent: 'space-between',
				boxSizing: 'border-box',
				width: '100%',
				height: '100%',
				padding: '60px 62px',
				backgroundColor: '#8cc0e7',
				color: INK,
				fontFamily: 'Geist Serif'
			}}
		>
			<img
				src={`data:image/png;base64,${watch.toString('base64')}`}
				width={660}
				height={765}
				style={{ position: 'absolute', left: 520, top: -67 }}
			/>
			<img
				src={`data:image/svg+xml;base64,${logo}`}
				height={48}
				style={{ alignSelf: 'flex-start' }}
			/>
			<div style={{ width: 460, fontSize: 80, letterSpacing: '-0.035em', lineHeight: 0.98 }}>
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
