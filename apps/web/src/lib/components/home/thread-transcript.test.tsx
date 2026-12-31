import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { render } from '@testing-library/react';
import { fixtureId } from '$lib/convex-test-client';
import { TranscriptStore, type TranscriptStoreApi } from '$lib/home/transcript-store';
import type { TranscriptEvent, TranscriptRow, WatchHandlers } from '$lib/types/sprocket';
import ThreadTranscript from './thread-transcript';

type Props = React.ComponentProps<typeof ThreadTranscript>;

type Watch = WatchHandlers<TranscriptEvent>;

const stops: Array<() => void> = [];

function snapshot(rows: TranscriptRow[]): TranscriptEvent {
	return { type: 'snapshot', rows, nextBefore: null, stale: false };
}

function waitForAbort({ signal }: Watch) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener('abort', () => resolve(), { once: true });
	});
}

function transcript(rows: TranscriptRow[], activeRunId: Props['activeRunId'] = 'run') {
	const threads: Watch[] = [];
	const works: Watch[] = [];
	const items: Watch[] = [];

	const api: TranscriptStoreApi = {
		fetchTranscriptRows: vi.fn(),
		fetchTranscriptRow: vi.fn(),
		watchTranscript: vi.fn((_scope, handlers) => {
			threads.push(handlers);

			return waitForAbort(handlers);
		}),
		watchTranscriptWork: vi.fn((_scope, handlers) => {
			works.push(handlers);

			return waitForAbort(handlers);
		}),
		watchTranscriptItem: vi.fn((_scope, handlers) => {
			items.push(handlers);

			return waitForAbort(handlers);
		})
	};

	const store = new TranscriptStore();

	function connect() {
		stops.push(
			store.watch({
				api,
				userId: 'user',
				threadId: fixtureId<'threadRecords'>('thread'),
				isCurrent: () => true
			})
		);
	}

	connect();
	threads[0].onEvent(snapshot(rows));
	const props: Props = { store, activeRunId, project: null, onLoadOlder: vi.fn() };
	const view = render(<ThreadTranscript {...props} />);

	return {
		...view,
		api,
		props,
		works,
		items,
		viewport: view.getByRole('region', { name: 'Conversation history' }),
		connect,
		emit(event: TranscriptEvent) {
			act(() => threads.at(-1)!.onEvent(event));
		},
		setProps(patch: Partial<Props>) {
			Object.assign(props, patch);
			view.rerender(<ThreadTranscript {...props} />);
		}
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
});

afterEach(() => {
	act(() => {
		for (const stop of stops.splice(0)) stop();
	});
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('keeps running reasoning-only work closed', () => {
	const view = transcript([
		{ id: 'work', runId: 'run', kind: 'work', toolCounts: {}, running: true }
	]);

	expect(view.getByRole('button', { name: 'Reasoning' }).getAttribute('aria-expanded')).toBe(
		'false'
	);
});
