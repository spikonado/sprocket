import { describe, expect, it } from 'vitest';
import { dataForThread, resolveProjectThreadSelection } from '$lib/project/threads';
import type { ThreadSummary } from '$lib/types/sprocket';
import { fixtureId } from '$lib/convex-test-client';

const threadId = fixtureId<'threadRecords'>;

function makeThreadSummary(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
	return {
		threadId: overrides.threadId ?? threadId('thread-record-1'),
		repositoryKey: overrides.repositoryKey ?? 'ws-1',
		title: 'Thread',
		selectedModel: overrides.selectedModel ?? 'model-one',
		reasoningEffort: overrides.reasoningEffort ?? 'medium',
		serviceTier: overrides.serviceTier ?? 'standard',
		lastMessageAt: 0,
		threadStatus: 'active',
		status: 'completed',
		...overrides
	};
}

describe('project thread helpers', () => {
	it('falls back to the newest thread only after the current id is cleared', () => {
		const newest = makeThreadSummary({
			threadId: threadId('thread-record-newest'),
			lastMessageAt: 30
		});

		expect(
			resolveProjectThreadSelection({
				threads: [newest],
				currentThreadId: null,
				currentWorkspacePath: '/workspaces/ws-1',
				draftWorkspacePath: null
			})
		).toBe(newest.threadId);
	});

	it('rejects stale thread-scoped query data', () => {
		const thread = makeThreadSummary();

		const activeThreadRecord = {
			_id: thread.threadId,
			title: thread.title
		};

		expect(dataForThread(thread, thread.threadId)).toBe(thread);
		expect(dataForThread(activeThreadRecord, thread.threadId)).toBe(activeThreadRecord);
		expect(dataForThread(thread, threadId('thread-record-2'))).toBeNull();
		expect(dataForThread(undefined, thread.threadId)).toBeNull();
	});
});
