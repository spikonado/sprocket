import { describe, expect, it, vi } from 'vitest';
import { createMarkdownBlockRenderer } from '$lib/chat/markdown';

function renderMarkdownBlocks(
	value: string,
	artifactIds: ReadonlySet<string>,
	openLinksInNewTab = false
) {
	return createMarkdownBlockRenderer()(value, artifactIds, openLinksInNewTab);
}

function renderMarkdown(value: string) {
	return renderMarkdownBlocks(value, new Set())
		.map((block) => (block.type === 'html' ? block.html : ''))
		.join('');
}

describe('renderMarkdown', () => {
	it('keeps Unicode text readable when KaTeX lacks font metrics', () => {
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

		try {
			const html = renderMarkdown(String.raw`$\text{λ}$ and $x^2$`);

			expect(html).toContain('<mtext>λ</mtext>');
			expect(html.match(/class="katex"/g)).toHaveLength(2);
			expect(html).not.toContain('class="katex-error"');
			expect(warning).not.toHaveBeenCalled();
		} finally {
			warning.mockRestore();
		}
	});

	it('keeps same-marker fences nested inside a Markdown code block', () => {
		const notes = '## Use it now\n\n```sh\nnpx usesprocket\n```\n\n## Changes';

		expect(renderMarkdown(`Notes:\n\n\`\`\`markdown\n${notes}\n\`\`\`\n\nDone.`)).toBe(
			'<p>Notes:</p>\n' +
				'<pre><code class="language-markdown">## Use it now\n\n```sh\nnpx usesprocket\n```\n\n## Changes\n</code></pre>\n' +
				'<p>Done.</p>\n'
		);
		expect(renderMarkdown('````markdown\n```sh\nnpx sprocket\n````\n\nDone.')).toContain(
			'</code></pre>\n<p>Done.</p>'
		);
	});
});
