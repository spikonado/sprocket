import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import ArtifactDisplay from './artifact-display';
import { useArtifactContents } from '$lib/home/artifact-queries';
import type { LocalApi } from '$lib/types/sprocket';

it('uses the local file path outside the workspace for relative images in the artifact panel', async () => {
	let artifact = {
		_id: 'notes',
		userId: 'user',
		repositoryKey: 'project',
		title: 'notes.md',
		content: '![Board](./board.png)',
		localPath: '/tmp/docs/notes.md',
		revision: 1,
		updatedAt: 1
	};

	let synced: Parameters<LocalApi['watchArtifactSync']>[1]['onEvent'] | undefined;

	const localApi: Pick<LocalApi, 'openArtifact' | 'watchArtifactSync'> = {
		openArtifact: async () => artifact,
		watchArtifactSync: (_request, { onEvent }) => {
			synced = onEvent;

			return new Promise<void>(() => {});
		}
	};

	function Panel() {
		const contents = useArtifactContents(localApi, 'user', 'project', [artifact._id]);

		return (
			<ArtifactDisplay
				title={artifact.title}
				artifactType="markdown"
				content={contents.get(artifact._id) ?? { status: 'loading' }}
				workspacePath="/tmp/project"
			/>
		);
	}

	render(<Panel />);
	await screen.findByRole('button', { name: 'View Board' });

	const imageUrl = () =>
		new URL(
			screen.getByRole('button', { name: 'View Board' }).getAttribute('src') ?? '',
			'http://localhost'
		);

	expect(imageUrl().searchParams.get('workspacePath')).toBe('/tmp/project');
	expect(imageUrl().searchParams.get('path')).toBe('/tmp/docs/./board.png');

	await act(async () => {
		artifact = { ...artifact, localPath: '/tmp/hardware/notes.md', revision: 2 };
		synced?.({ artifactIds: [artifact._id] });
	});
	expect(imageUrl().searchParams.get('path')).toBe('/tmp/hardware/./board.png');
});
