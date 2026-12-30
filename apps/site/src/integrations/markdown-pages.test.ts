import { expect, test } from 'bun:test';
import { htmlToMarkdown } from './markdown-pages';

const page = (head: string, main: string) =>
	`<html><head><title>Robots | Sprocket</title><meta name="description" content="Build robots.">${head}</head><body><nav><a href="/">Home</a></nav><main>${main}</main></body></html>`;

test('converts the main content to Markdown with absolute links', () => {
	const markdown = htmlToMarkdown(
		page(
			'',
			'<h1>Robots</h1><script>track()</script><img src="/logo.svg" alt=""><p><a href="/pricing">Pricing</a><span>Next</span></p>'
		),
		new URL('https://usesprocket.dev/robots')
	);

	expect(markdown).toBe(
		'---\ntitle: "Robots | Sprocket"\ndescription: "Build robots."\nurl: https://usesprocket.dev/robots\n---\n\n# Robots\n\n[Pricing](https://usesprocket.dev/pricing) Next\n'
	);
});

test('skips pages that ask not to be indexed', () => {
	expect(
		htmlToMarkdown(
			page('<meta name="robots" content="noindex,nofollow">', '<h1>Signed in</h1>'),
			new URL('https://usesprocket.dev/signed-in')
		)
	).toBeUndefined();
});
