import { handle } from '@astrojs/cloudflare/handler';
import { markdownPath, SITE_URL } from './lib/seo';

const DOCS_ORIGIN = 'https://spikonado.manicule.dev';
const CONVEX_SITE_ORIGIN = 'https://original-jaguar-930.convex.site';
const PRODUCTION_HOST = 'usesprocket.dev';

// The docs host publishes these agent discovery files for its MCP server and skill under /docs.
const DOCS_DISCOVERY_FILES = ['/.well-known/ai-catalog.json', '/.well-known/mcp/server-card.json'];

const HOMEPAGE_LINKS = [
	'</index.md>; rel="alternate"; type="text/markdown"',
	'</llms.txt>; rel="describedby"; type="text/plain"',
	'</.well-known/ai-catalog.json>; rel="ai-catalog"',
	'</docs>; rel="service-doc"'
].join(', ');

function upstreamUrl({ hostname, pathname, search }: URL): string | undefined {
	if (pathname === '/docs' || pathname.startsWith('/docs/')) return DOCS_ORIGIN + pathname + search;

	if (
		DOCS_DISCOVERY_FILES.includes(pathname) ||
		pathname.startsWith('/.well-known/agent-skills/')
	) {
		return `${DOCS_ORIGIN}/docs${pathname}`;
	}

	// Production Convex registers these production URLs, so previews must not proxy them.
	if (hostname !== PRODUCTION_HOST) return undefined;

	if (pathname === '/oauth/mcp/client-metadata.json') {
		return `${CONVEX_SITE_ORIGIN}/oauth/mcp/site-metadata.json`;
	}

	if (pathname === '/oauth/mcp/callback') return CONVEX_SITE_ORIGIN + pathname + search;
}

function quality(accept: string, mediaType: string): number {
	for (const range of accept.split(',')) {
		const [type = '', ...parameters] = range.split(';').map((part) => part.trim());

		if (type.toLowerCase() !== mediaType) continue;

		const q = parameters.find((parameter) => parameter.startsWith('q='));

		return q ? Number(q.slice(2)) || 0 : 1;
	}

	return 0;
}

/** Agents that list Markdown at least as high as HTML get the page's Markdown copy. */
function prefersMarkdown(request: Request): boolean {
	const accept = request.headers.get('Accept') ?? '';
	const markdown = quality(accept, 'text/markdown');

	return markdown > 0 && markdown >= quality(accept, 'text/html');
}

/** Points search engines at the HTML page so they don't index its Markdown copy separately. */
function asMarkdown(response: Response, pagePathname: string): Response {
	const markdown = new Response(response.body, response);

	markdown.headers.set('Content-Type', 'text/markdown; charset=utf-8');
	markdown.headers.set('Link', `<${new URL(pagePathname, SITE_URL).href}>; rel="canonical"`);
	markdown.headers.append('Vary', 'Accept');

	return markdown;
}

async function servePage(request: Request, env: Env, context: ExecutionContext) {
	const url = new URL(request.url);

	if (request.method !== 'GET' && request.method !== 'HEAD') return handle(request, env, context);

	if (url.pathname.endsWith('.md')) {
		const markdown = await handle(request, env, context);
		const pagePathname = url.pathname.replace(/\.md$/, '').replace(/^\/index$/, '/');

		return markdown.ok ? asMarkdown(markdown, pagePathname) : markdown;
	}

	if (/\.[^/]+$/.test(url.pathname)) return handle(request, env, context);

	if (prefersMarkdown(request)) {
		const markdown = await handle(
			new Request(new URL(markdownPath(url.pathname), url), request),
			env,
			context
		);

		if (markdown.ok) return asMarkdown(markdown, url.pathname);
	}

	const page = await handle(request, env, context);

	if (!page.headers.get('Content-Type')?.startsWith('text/html')) return page;

	const response = new Response(page.body, page);

	response.headers.append('Vary', 'Accept');

	if (url.pathname === '/') response.headers.append('Link', HOMEPAGE_LINKS);

	return response;
}

export default {
	fetch(request, env, context) {
		const upstream = upstreamUrl(new URL(request.url));

		if (!upstream) return servePage(request, env, context);

		return fetch(upstream, {
			method: request.method,
			headers: request.headers,
			body: request.body,
			redirect: 'manual'
		});
	}
} satisfies ExportedHandler<Env>;
