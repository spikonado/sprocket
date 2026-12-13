import type { APIRoute } from 'astro';
import { renderOgImagePng } from '@/lib/og-image';
import { projects } from '@/lib/projects';

export function getStaticPaths() {
	return [
		{ params: { path: undefined } },
		...projects.map(({ slug, title, name }) => ({
			params: { path: `projects/${slug}` },
			props: { project: { slug, title, name } }
		}))
	];
}

export const GET: APIRoute = async ({ props }) => {
	return new Response(new Uint8Array(await renderOgImagePng(props.project)), {
		headers: { 'Content-Type': 'image/png' }
	});
};
