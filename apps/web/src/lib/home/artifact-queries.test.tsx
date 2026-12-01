import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useArtifactContents } from './artifact-queries';
import type { LocalApi } from '$lib/types/sprocket';

it('shows loading instead of hidden content when reopening an artifact', async () => {
	const artifact = {
		_id: 'notes',
		userId: 'user',
		repositoryKey: 'project',
		title: 'notes.md',
		content: 'Initial content',
		localPath: '/tmp/notes.md',
		revision: 1,
		updatedAt: 1
	};

	const localApi: Pick<LocalApi, 'openArtifact' | 'watchArtifactSync'> = {
		openArtifact: vi.fn<LocalApi['openArtifact']>().mockResolvedValueOnce(artifact),
		watchArtifactSync: () => new Promise<void>(() => {})
	};

	const { result, rerender } = renderHook(
		(keys: string[]) => useArtifactContents(localApi, 'user', 'project', keys),
		{ initialProps: [artifact._id] }
	);

	await act(async () => {});
	expect(result.current.get(artifact._id)).toMatchObject({
		status: 'ready',
		content: artifact.content
	});

	rerender([]);
	expect(result.current.size).toBe(0);
	let finishOpen: (value: typeof artifact) => void = () => {};

	vi.mocked(localApi.openArtifact).mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finishOpen = resolve;
			})
	);
	rerender([artifact._id]);
	expect(result.current.get(artifact._id)).toEqual({ status: 'loading' });

	await act(async () => {
		finishOpen({ ...artifact, content: 'Current content' });
	});
	expect(result.current.get(artifact._id)).toMatchObject({
		status: 'ready',
		content: 'Current content'
	});
});
