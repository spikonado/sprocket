import { expect, it, vi } from 'vitest';
import { markdownFileTarget, openMarkdownLink } from './markdown-file-links';

const thread = '/repo/.worktrees/feature';

const roots = [thread, '/repo'];

it('opens the fallback when the file is gone', async () => {
	const openFile = vi.fn();

	await openMarkdownLink(
		{
			...markdownFileTarget('/tmp/deleted.pdf', roots)!,
			name: 'deleted.pdf',
			fallback: { ...markdownFileTarget('/cache/copy.md', roots)!, readOnly: true }
		},
		{
			roots,
			entryKind: async ({ path }) => {
				if (path === 'deleted.pdf') throw new Error('No such file');

				return 'file';
			},
			openFile,
			openDirectory: vi.fn()
		}
	);

	expect(openFile.mock.calls).toEqual([
		[{ workspacePath: '/cache', path: 'copy.md', name: 'deleted.pdf', readOnly: true }]
	]);
});
