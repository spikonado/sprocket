import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalClient } from '$lib/local/client';
import { fixtureId } from '$lib/convex-test-client';

const runId = fixtureId<'runs'>;

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('run cancellation local API', () => {
	it('accepts the boolean returned by the cancellation mutation', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response('true', {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
			)
		);

		await expect(
			createLocalClient('http://127.0.0.1:7731').requestRunCancellation({
				userId: 'user-1',
				runId: runId('run-1')
			})
		).resolves.toBeUndefined();
	});
});

describe('agent launch', () => {
	it('stops waiting for an agent launch the server never answers', async () => {
		vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
			AbortSignal.abort(new DOMException('signal timed out', 'TimeoutError'))
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				throw init?.signal?.reason;
			})
		);

		await expect(
			createLocalClient('http://127.0.0.1:7731').runAgent({
				userId: 'user-1',
				prompt: 'Inspect src/lib.rs',
				fileIds: [],
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				serviceTier: 'standard',
				submissionId: 'submission-1',
				workspacePath: '/work'
			})
		).rejects.toThrow('Sprocket did not start the agent in time. Send your message again.');
	});
});

describe('chatgpt local sign-in', () => {
	it('sends account IDs in priority order', async () => {
		const fetch = vi.fn(async () => Response.json(null));
		vi.stubGlobal('fetch', fetch);

		await createLocalClient('http://127.0.0.1:7731').reorderChatGptAccounts({
			userId: 'user-1',
			connectionIds: ['conn-2', 'conn-1', 'conn-3']
		});

		expect(fetch).toHaveBeenCalledWith(
			'http://127.0.0.1:7731/api/chatgpt/reorder',
			expect.objectContaining({
				method: 'POST',
				body: JSON.stringify({ userId: 'user-1', connectionIds: ['conn-2', 'conn-1', 'conn-3'] })
			})
		);
	});
});
