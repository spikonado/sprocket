import { describe, expect, it, vi } from 'vitest';
import answer from './fixtures/streamed-answer.md?raw';
import { createMarkdownBlockRenderer, type MarkdownBlock } from '$lib/chat/markdown';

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
	it.each([
		['dollar inline', String.raw`The result is $x^2 + y_1$.`, false],
		['parenthesis inline', String.raw`The result is \(x^2 + y_1\).`, false],
		['dollar display', String.raw`$$\frac{1}{2}$$`, true],
		['bracket display', String.raw`\[\frac{1}{2}\]`, true],
		['multiline display', '$$\n\\begin{aligned}x &= 1 \\\\\ny &= 2\\end{aligned}\n$$', true],
		['matrix', String.raw`\[\begin{bmatrix}1 & 2 \\ 3 & 4\end{bmatrix}\]`, true],
		['nested radicals', String.raw`$\sqrt{1 + \sqrt{x}}$`, false],
		['limits', String.raw`\[\sum_{n=1}^{\infty}\frac{1}{n^2} = \frac{\pi^2}{6}\]`, true],
		['reflected text', String.raw`$\reflectbox{ABC}$`, false],
		['maps from', String.raw`$A \mapsfrom B$`, false]
	])('renders %s math with accessible markup', (_case, markdown, display) => {
		const html = renderMarkdown(markdown);

		expect(html).toContain('class="katex"');
		expect(html).toContain('<math');
		expect(html).toContain('class="katex-html" aria-hidden="true"');
		expect(html.includes('class="katex-display"')).toBe(display);
		expect(html).not.toContain('class="katex-error"');
		expect(html).not.toContain('<annotation');
	});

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

	it.each([
		[String.raw`*before $a*b$ after*`, 'em'],
		[String.raw`**before \(a*b\) after**`, 'strong'],
		[String.raw`_before $a_b$ after_`, 'em'],
		[String.raw`~~before $a~~b$ after~~`, 'del']
	])('preserves math within Markdown emphasis: %s', (markdown, tag) => {
		const html = renderMarkdown(markdown);

		expect(html).toContain(`<${tag}>before <span class="katex">`);
		expect(html).toContain(` after</${tag}>`);
	});

	it('preserves currency next to code and formatting around literal dollars', () => {
		expect(renderMarkdown('Costs $5; use `$HOME` for the path.')).toBe(
			'<p>Costs $5; use <code>$HOME</code> for the path.</p>\n'
		);

		const html = renderMarkdown('*before `$x`* and **$y$**');

		expect(html).toContain('<em>before <code>$x</code></em> and <strong><span class="katex">');
		expect(html).toContain('</span></strong>');
		expect(renderMarkdown(String.raw`*before \$x* and **$y$**`)).toContain(
			'<em>before $x</em> and <strong><span class="katex">'
		);
	});

	it.each([
		['currency', 'Costs $5 and $10.'],
		['escaped dollars', String.raw`Use \$x\$ literally.`],
		['inline code', '`$x^2$` and `\\(y_1\\)`'],
		['fenced code', '```latex\n$x^2$\n\\[y_1\\]\n```'],
		['indented code', '    $$x^2$$'],
		['raw code', String.raw`<code>$x^2$</code>`],
		['unfinished inline math', String.raw`The result is $\frac{1}`]
	])('keeps %s readable as literal text', (_case, markdown) => {
		const html = renderMarkdown(markdown);

		expect(html).not.toContain('class="katex"');
		expect(html).toContain('$');
	});

	it('keeps malformed math readable alongside valid math', () => {
		const html = renderMarkdown(String.raw`$\frac{$ and $x^2$`);

		expect(html).toContain('class="katex-error"');
		expect(html).toContain('\\frac{');
		expect(html).toContain('class="katex"');
	});

	it('sanitizes unsafe html', () => {
		const html = renderMarkdown('<script>alert("xss")</script><strong>safe</strong>');

		expect(html).not.toContain('<script>');
		expect(html).toContain('<strong>safe</strong>');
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

	it('renders soft line breaks as <br> outside code', () => {
		expect(
			renderMarkdown(
				'one\ntwo **bold**\n_em_\n\n- item\n  more\n\n> quote\n> more\n\n`a\nb`\n\n```\nc\nd\n```\n\n| x |\n| - |\n| y |'
			)
		).toBe(
			'<p>one<br>two <strong>bold</strong><br><em>em</em></p>\n' +
				'<ul>\n<li>item<br>more</li>\n</ul>\n' +
				'<blockquote>\n<p>quote<br>more</p>\n</blockquote>\n' +
				'<p><code>a b</code></p>\n' +
				'<pre><code>c\nd\n</code></pre>\n' +
				'<table>\n<thead>\n<tr>\n<th>x</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>y</td>\n</tr>\n</tbody>\n</table>\n'
		);
	});

	it('shows the private-use characters it reserves as replacement characters', () => {
		expect(renderMarkdown('a \uE0000\uE001 and $x$')).toMatch(
			/^<p>a \uFFFD0\uFFFD and <span class="katex">/
		);
	});
});

describe('renderMarkdownBlocks', () => {
	it('renders a visual once its fence closes', () => {
		const visual = '```jsx-visual\nfunction App() {}\n';

		expect(renderMarkdownBlocks(`Before\n\n${visual}\`\`\``, new Set())).toEqual([
			{ type: 'html', html: '<p>Before</p>\n' },
			{ type: 'visual', kind: 'react', source: 'function App() {}' }
		]);
		expect(renderMarkdownBlocks(visual, new Set())).toEqual([
			{ type: 'html', html: expect.stringContaining('language-jsx-visual') }
		]);
		expect(renderMarkdownBlocks('````html-visual\n<pre>\n```\n', new Set())).toEqual([
			{ type: 'html', html: expect.stringContaining('language-html-visual') }
		]);
	});

	it('renders a Mermaid diagram once its fence closes', () => {
		const diagram = '```mermaid\ngraph TD\n  A --> B\n';

		expect(renderMarkdownBlocks(`${diagram}\`\`\``, new Set())).toEqual([
			{
				type: 'mermaid',
				source: 'graph TD\n  A --> B',
				codeHtml: expect.stringContaining('language-mermaid')
			}
		]);
		expect(renderMarkdownBlocks(diagram, new Set())).toEqual([
			{ type: 'html', html: expect.stringContaining('language-mermaid') }
		]);
	});

	it('renders math on both sides of an artifact reference', () => {
		const blocks = renderMarkdownBlocks('$x^2$\n\nartifact:known\n\n\\[y_1\\]', new Set(['known']));

		expect(blocks).toEqual([
			{ type: 'html', html: expect.stringContaining('class="katex"') },
			{ type: 'artifact', artifactId: 'known' },
			{ type: 'html', html: expect.stringContaining('class="katex-display"') }
		]);
	});

	it('replaces existing link targets when links should open in a new tab', () => {
		const blocks = renderMarkdownBlocks(
			'<a href="https://example.com" target="named-frame" rel="opener">example</a>',
			new Set(),
			true
		);

		expect(blocks).toEqual([
			{
				type: 'html',
				html: '<p><a target="_blank" rel="noopener noreferrer" href="https://example.com">example</a></p>\n'
			}
		]);
	});

	it('turns a known standalone artifact reference into a separate block', () => {
		expect(
			renderMarkdownBlocks(
				'Here is the result.\n\nartifact:ks73zzsnfj2najtd871p43f45s8ec23d\n\nDone.',
				new Set(['ks73zzsnfj2najtd871p43f45s8ec23d'])
			)
		).toEqual([
			{ type: 'html', html: '<p>Here is the result.</p>\n' },
			{ type: 'artifact', artifactId: 'ks73zzsnfj2najtd871p43f45s8ec23d' },
			{ type: 'html', html: '<p>Done.</p>\n' }
		]);
	});

	it.each([
		['unknown reference', 'artifact:missing'],
		['inline reference', 'See artifact:known for details.'],
		['inline code', '`artifact:known`'],
		['fenced code', '```text\nartifact:known\n```'],
		['block quote', '> artifact:known'],
		['list item', '- artifact:known'],
		['raw HTML', '<p>artifact:known</p>']
	])('leaves a %s as markdown', (_case, markdown) => {
		const blocks = renderMarkdownBlocks(markdown, new Set(['known']));

		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toMatchObject({
			type: 'html',
			html: expect.stringContaining('artifact:')
		});
	});
});

describe('streamed Markdown', () => {
	it('reuses finished blocks as text streams', () => {
		const render = createMarkdownBlockRenderer();
		const ids = new Set<string>();
		const finished = '**Finished** with `code` and [a link](x).\n \t\n';

		const first = render(`${finished}Draft`, ids);
		const appended = render(`${finished}Draft grows`, ids);

		expect(appended[0]).toBe(first[0]);
		expect(render(`${finished}Draft grows`, new Set())).toBe(appended);

		const completed = render(`${finished}Draft grows\n\n`, ids);
		const next = render(`${finished}Draft grows\n\nNext`, ids);

		expect(next[0]).toBe(first[0]);
		expect(next[1]).toBe(completed[1]);
	});

	it.each([
		['prose', '**First.**\n\nSecond with ~~strikethrough~~.\n\nThird.'],
		[
			'inline code and links',
			'Run `a\n\nb` and [x](y).\n\nAfter `c` [z].\n\n[z]: https://example.com'
		],
		['references', '[guide][ref]\n\nartifact:known\n\n[ref]: https://example.com "Guide"'],
		['nested definitions', '[ref]\n\n> [ref]: https://example.com'],
		['lists', '- first\n\n- second\n\n  continuation\n\nAfter.'],
		['quotes', '> first\n\n> second\n\nAfter.'],
		['indented code', '    first\n\n    second\n\nAfter.'],
		['fences', '```mermaid\ngraph TD\n\nA --> B\n```\n\nAfter.'],
		['streaming JSON', '```json-render\n{"root":"ci","elements":{}}\n```'],
		['nested fences', '```markdown\nBefore\n\n```sh\necho hi\n```\n\nAfter\n```'],
		['tables', 'Name | Value\n--- | ---\nA | 1\n\nAfter.'],
		['setext headings', 'Heading\n---\n\nAfter.'],
		['HTML', '<div>\n\n**Inside**\n\n</div>\n\nAfter.'],
		['math', '$$x\n\n+ y$$\n\nAfter.'],
		['math delimiters', String.raw`Inline \(a^2\) and $b_1$, then` + '\n\n\\[c\\]\n\n$$d$$'],
		['CRLF', 'First.\r\n\r\nSecond.'],
		['cards', 'artifact:known\n\nkicad:boards/main.kicad_pro\n\nAfter.']
	])('matches whole-document rendering at every append for %s', (_name, source) => {
		const render = createMarkdownBlockRenderer();
		const ids = new Set(['known']);

		for (let length = 0; length <= source.length; length++) {
			const content = 'Finished.\n\n' + source.slice(0, length);

			expect(render(content, ids, true), content).toEqual(renderMarkdownBlocks(content, ids, true));
		}
	});

	it('matches a full parse across initial chunks, replacements, and option changes', () => {
		const render = createMarkdownBlockRenderer();
		render('First.\n\n    ', new Set());
		expect(render('First.\n\n    code', new Set())).toEqual(
			renderMarkdownBlocks('First.\n\n    code', new Set())
		);

		const content = 'artifact:known\n\nTail';

		expect(render(content, new Set(['known']))[0]).toEqual({
			type: 'artifact',
			artifactId: 'known'
		});
		expect(render(content, new Set())).toEqual(renderMarkdownBlocks(content, new Set()));

		const replacement = 'Replacement\n\nhttps://example.com';
		render(replacement, new Set());
		expect(render(replacement, new Set(), true)).toEqual(
			renderMarkdownBlocks(replacement, new Set(), true)
		);
		expect(render('Shorter', new Set())).toEqual(renderMarkdownBlocks('Shorter', new Set()));
	});

	it('keeps finished blocks and ends with the one-shot render while an answer streams', () => {
		const render = createMarkdownBlockRenderer();
		const ids = new Set<string>();
		const snapshots: MarkdownBlock[][] = [];

		for (let length = 1; length <= answer.length; length++) {
			snapshots.push(render(answer.slice(0, length), ids, true));
		}

		const heading = snapshots[100][0];

		const finishedCode = snapshots
			.flat()
			.find((block) => block.type === 'html' && block.html.startsWith('<pre><code'));

		expect(snapshots.at(-1)).toEqual(renderMarkdownBlocks(answer, new Set(), true));
		expect(heading).toMatchObject({ type: 'html', html: expect.stringContaining('<h2>') });
		expect(snapshots.at(-1)![0]).toBe(heading);
		expect(snapshots.at(-1)).toContain(finishedCode);

		for (const length of [400, 1200, 2100, 3000]) {
			const prefix = answer.slice(0, length);

			expect(snapshots[length - 1], prefix).toEqual(renderMarkdownBlocks(prefix, new Set(), true));
		}
	});

	it('updates earlier blocks when a later reference definition resolves them', () => {
		const render = createMarkdownBlockRenderer();
		const before = render('[guide][ref] and a note[^1].\n\nMore.\n\n', new Set());

		const after = render(
			'[guide][ref] and a note[^1].\n\nMore.\n\n[ref]: https://example.com\n\n[^1]: Note.',
			new Set()
		);

		expect(before[0]).toEqual({ type: 'html', html: '<p>[guide][ref] and a note[^1].</p>\n' });
		expect(after[0]).toMatchObject({
			html: expect.stringContaining('<a href="https://example.com">guide</a>')
		});
		expect(after[1]).toBe(before[1]);
		expect(after.at(-1)).toMatchObject({ html: expect.stringContaining('Note.') });
	});

	it('splits a known artifact reference into its own block as soon as it streams', () => {
		const render = createMarkdownBlockRenderer();
		const ids = new Set(['known']);
		const intro = render('Intro\n\nartifact:know', ids);
		const reference = render('Intro\n\nartifact:known', ids);
		const done = render('Intro\n\nartifact:known\n\nDone.', ids);

		expect(intro).toEqual([
			{ type: 'html', html: '<p>Intro</p>\n' },
			{ type: 'html', html: '<p>artifact:know</p>\n' }
		]);
		expect(reference[1]).toEqual({ type: 'artifact', artifactId: 'known' });
		expect(done).toEqual([intro[0], reference[1], { type: 'html', html: '<p>Done.</p>\n' }]);
		expect(done[0]).toBe(intro[0]);
	});

	it('turns only Markdown reference paragraphs into cards', () => {
		const render = createMarkdownBlockRenderer();
		const ids = new Set(['known']);
		render('<p>artifact:known</p>', ids);

		expect(render('<p>artifact:known</p>\n\nartifact:known', ids)).toEqual([
			{ type: 'html', html: '<p>artifact:known</p>\n' },
			{ type: 'artifact', artifactId: 'known' }
		]);
	});

	it('turns standalone model, video, audio and PDF image paragraphs into viewer blocks', () => {
		const render = createMarkdownBlockRenderer();

		const blocks = render(
			'![Enclosure](cad/enclosure.step)\n\n![Photo](images/photo.png)\n\n![Demo](out/demo%20run.MP4)\n\n![](https://example.com/note.mp3?key=1)\n\n![Datasheet](docs/ne555.PDF)',
			new Set()
		);

		expect(blocks).toEqual([
			{ type: 'model', path: 'cad/enclosure.step', alt: 'Enclosure' },
			{ type: 'html', html: '<p><img src="images/photo.png" alt="Photo"></p>\n' },
			{ type: 'media', kind: 'video', path: 'out/demo%20run.MP4', alt: 'Demo' },
			{ type: 'media', kind: 'audio', path: 'https://example.com/note.mp3?key=1', alt: '' },
			{ type: 'media', kind: 'pdf', path: 'docs/ne555.PDF', alt: 'Datasheet' }
		]);
	});
});
