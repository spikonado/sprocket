import { handle } from '@astrojs/cloudflare/handler';

const DOCS_ORIGIN = 'https://spikonado.manicule.dev';
const CONVEX_SITE_ORIGIN = 'https://original-jaguar-930.convex.site';
const PRODUCTION_HOST = 'usesprocket.dev';

function upstreamUrl({ hostname, pathname, search }: URL): string | undefined {
	if (pathname === '/docs' || pathname.startsWith('/docs/')) return DOCS_ORIGIN + pathname + search;

	if (pathname === '/llms.txt' || pathname === '/.well-known/llms.txt') {
		return `${DOCS_ORIGIN}/docs/llms.txt`;
	}

	// Production Convex registers these production URLs, so previews must not proxy them.
	if (hostname !== PRODUCTION_HOST) return undefined;

	if (pathname === '/oauth/mcp/client-metadata.json') {
		return `${CONVEX_SITE_ORIGIN}/oauth/mcp/site-metadata.json`;
	}

	if (pathname === '/oauth/mcp/callback') return CONVEX_SITE_ORIGIN + pathname + search;
}

export default {
	fetch(request, env, context) {
		const upstream = upstreamUrl(new URL(request.url));

		if (!upstream) return handle(request, env, context);

		return fetch(upstream, {
			method: request.method,
			headers: request.headers,
			body: request.body,
			redirect: 'manual'
		});
	}
} satisfies ExportedHandler<Env>;
