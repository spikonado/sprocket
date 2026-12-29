import type { AstroIntegration } from 'astro';
import { access, readFile, writeFile } from 'node:fs/promises';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { parse } from 'node-html-parser';
import { markdownDocument, markdownPath } from '../lib/seo.ts';

const NON_CONTENT = [
	'script',
	'style',
	'template',
	'svg',
	'canvas',
	'iframe',
	'noscript',
	'dialog',
	'[aria-hidden="true"]',
	'img[alt=""]'
].join(',');

/** Returns `undefined` for pages that ask not to be indexed. */
export function htmlToMarkdown(html: string, pageUrl: URL): string | undefined {
	const document = parse(html);

	if (document.querySelector('meta[name="robots"]')?.getAttribute('content')?.includes('noindex')) {
		return undefined;
	}

	const main = document.querySelector('main');

	if (!main) {
		throw new Error(`${pageUrl.pathname} has no <main> to convert to Markdown`);
	}

	for (const node of main.querySelectorAll(NON_CONTENT)) {
		node.remove();
	}

	// Layouts often place elements side by side with no whitespace, which would merge their words.
	for (const element of main.querySelectorAll('*')) {
		const next = element.nextSibling;

		if (next && /\S$/.test(element.text) && /^\w/.test(next.text)) {
			element.insertAdjacentHTML('afterend', ' ');
		}
	}

	for (const [selector, attribute] of [
		['a[href]', 'href'],
		['img[src]', 'src']
	] as const) {
		for (const element of main.querySelectorAll(selector)) {
			const value = element.getAttribute(attribute);

			if (value) {
				element.setAttribute(attribute, new URL(value, pageUrl).href);
			}
		}
	}

	return markdownDocument({
		title: document.querySelector('title')?.text ?? '',
		description: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '',
		url: pageUrl.href,
		body: NodeHtmlMarkdown.translate(main.innerHTML)
	});
}

async function findHtmlFile(dir: URL, route: string): Promise<URL | undefined> {
	const candidates = route ? [`${route}/index.html`, `${route}.html`] : ['index.html'];

	for (const candidate of candidates) {
		const file = new URL(candidate, dir);

		const found = await access(file).then(
			() => true,
			() => false
		);

		if (found) {
			return file;
		}
	}
}

/** Writes a Markdown copy of every prerendered page next to its HTML, for AI agents. */
export default function markdownPages(): AstroIntegration {
	let site: URL;

	return {
		name: 'markdown-pages',
		hooks: {
			'astro:config:done': ({ config }) => {
				if (!config.site) {
					throw new Error('markdown-pages needs `site` to write absolute links');
				}

				site = new URL(config.site);
			},
			'astro:build:done': async ({ dir, pages }) => {
				for (const { pathname } of pages) {
					const route = pathname.replace(/^\/|\/$/g, '');
					const htmlFile = await findHtmlFile(dir, route);

					if (!htmlFile) {
						continue;
					}

					const pageUrl = new URL(`/${route}`, site);
					const markdown = htmlToMarkdown(await readFile(htmlFile, 'utf8'), pageUrl);

					if (markdown) {
						await writeFile(new URL(`.${markdownPath(route)}`, dir), markdown);
					}
				}
			}
		}
	};
}
