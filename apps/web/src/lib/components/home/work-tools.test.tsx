import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import { MarkdownFileLinksContext } from '$lib/chat/markdown-file-links';
import { fixtureId } from '$lib/convex-test-client';
import { TranscriptStore } from '$lib/home/transcript-store';
import type {
	TranscriptEvent,
	TranscriptRow,
	TranscriptScopeRequest,
	TranscriptSnapshot,
	WatchHandlers
} from '$lib/types/sprocket';
import WorkTools from './work-tools';

type ToolRow = Extract<TranscriptRow, { kind: 'tool' }>;

function tool(overrides: Partial<ToolRow> = {}): ToolRow {
	return {
		id: 'tool',
		runId: 'saved-run',
		kind: 'tool',
		name: 'exec_cmd',
		label: 'Server label',
		summary: 'Server summary',
		hasMore: false,
		status: 'completed',
		...overrides
	};
}

function snapshot(row: ToolRow): TranscriptSnapshot {
	return { type: 'snapshot', rows: [row], nextBefore: null, stale: false };
}

function watch(_request: TranscriptScopeRequest, { signal }: WatchHandlers<TranscriptEvent>) {
	return new Promise<void>((resolve) => {
		signal.addEventListener('abort', () => resolve(), { once: true });
	});
}

function transcript(row: ToolRow, detail: ToolRow = row) {
	const api = {
		fetchTranscriptRows: vi.fn(async () => snapshot(row)),
		fetchTranscriptRow: vi.fn(async () => ({ row })),
		watchTranscript: vi.fn(watch),
		watchTranscriptWork: vi.fn(watch),
		watchTranscriptItem: vi.fn(
			(
				request: TranscriptScopeRequest & { rowId: string },
				handlers: WatchHandlers<TranscriptEvent>
			) => {
				handlers.onEvent(snapshot(detail));

				return watch(request, handlers);
			}
		)
	};

	const store = new TranscriptStore();
	vi.spyOn(store, 'openItem');
	onTestFinished(
		store.watch({
			api,
			userId: 'user',
			threadId: fixtureId<'threadRecords'>('thread'),
			isCurrent: () => true
		})
	);
	api.watchTranscript.mock.calls[0][1].onEvent(snapshot(row));

	function update(next: ToolRow, full = false) {
		const handlers = full
			? api.watchTranscriptItem.mock.calls.at(-1)![1]
			: api.watchTranscript.mock.calls[0][1];

		handlers.onEvent({ type: 'batch', updates: [{ type: 'row', row: next }] });
	}

	return { store, api, update, props: { store, rowId: row.id } };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('tool rows', () => {
	it('opens the parsed file from its row without loading details', () => {
		const { store, props } = transcript(
			tool({
				name: 'parse_file',
				hasMore: true,
				action: {
					kind: 'openFile',
					name: 'design.pdf',
					path: '/repo/docs/design.pdf',
					fallbackPath: '/cache/copy.md'
				}
			})
		);

		const open = vi.fn();

		const view = render(
			<MarkdownFileLinksContext value={{ roots: ['/repo'], open }}>
				<WorkTools {...props} />
			</MarkdownFileLinksContext>
		);

		fireEvent.click(within(view.container).getByRole('button'));
		expect(store.openItem).not.toHaveBeenCalled();
		expect(open).toHaveBeenCalledWith({
			workspacePath: '/repo',
			path: 'docs/design.pdf',
			name: 'design.pdf',
			knownDirectory: false,
			fallback: {
				workspacePath: '/cache',
				path: 'copy.md',
				knownDirectory: false,
				readOnly: true
			}
		});
	});
});
