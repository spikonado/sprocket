import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { fixtureId } from '$lib/convex-test-client';
import TranscriptAttachment from './transcript-attachment';

it('shows a deleted file as deleted', () => {
	const { getByText } = render(
		<TranscriptAttachment
			attachment={{ name: 'robot.png', mediaType: 'image/png', size: 1 }}
			url={null}
			onOpen={vi.fn()}
		/>
	);

	expect(getByText('robot.png (deleted)')).toBeTruthy();
});

it('offers a TypeScript file reported as a transport stream as a download', () => {
	const { getByRole } = render(
		<TranscriptAttachment
			attachment={{
				fileId: fixtureId<'files'>('file'),
				name: 'index.ts',
				mediaType: 'video/mp2t',
				size: 1
			}}
			url="/index.ts"
			onOpen={vi.fn()}
		/>
	);

	expect(getByRole('link', { name: 'Download index.ts' }).getAttribute('download')).toBe(
		'index.ts'
	);
});
