import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { SITE_URL } from '@/lib/seo';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

export async function renderOgImagePng(project?: { slug: string; name: string; title: string }) {
	const assets = join(process.cwd(), 'src/assets');

	const [font, lockup, image] = await Promise.all([
		readFile(
			join(process.cwd(), 'node_modules/@fontsource/geist/files/geist-latin-600-normal.woff')
		),
		readFile(join(assets, 'sprocket-lockup.svg'), 'utf8'),
		sharp(join(assets, `${project?.slug ?? 'field-exploded'}.webp`))
			.resize(500, 500, { fit: 'inside' })
			.png()
			.toBuffer()
	]);

	const logo = Buffer.from(lockup.replace('currentColor', '#10141b')).toString('base64');

	const svg = await satori(
		<div
			style={{
				display: 'flex',
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				alignItems: 'center',
				justifyContent: 'space-between',
				padding: '64px',
				backgroundImage: 'linear-gradient(105deg, #fff 25%, #eaf3ff 100%)',
				color: '#10141b',
				fontFamily: 'Geist',
				fontWeight: 600
			}}
		>
			<div
				style={{
					display: 'flex',
					width: 550,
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
				<div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
					{project && <div style={{ color: '#155fdd', fontSize: 28 }}>{project.name}</div>}
					<div style={{ fontSize: project ? 58 : 74, letterSpacing: '-0.06em', lineHeight: 1.04 }}>
						{project?.title ?? 'The AI agent for hardware and software.'}
					</div>
				</div>
				<div style={{ fontSize: 24, color: '#155fdd' }}>{new URL(SITE_URL).host}</div>
			</div>
			<img
				src={`data:image/png;base64,${image.toString('base64')}`}
				width={480}
				height={480}
				style={{ borderRadius: 20, objectFit: 'contain' }}
			/>
		</div>,
		{
			width: OG_IMAGE_WIDTH,
			height: OG_IMAGE_HEIGHT,
			fonts: [{ name: 'Geist', data: font, weight: 600 }]
		}
	);

	return sharp(Buffer.from(svg)).png().toBuffer();
}
