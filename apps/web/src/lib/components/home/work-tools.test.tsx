import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { HighlightRequest, HighlightResponse } from '$lib/chat/code-highlighting-client';
import { highlightCode } from '$lib/chat/code-highlighting';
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
	it('highlights each command of an expanded poll row inside its summary', async () => {
		vi.stubGlobal(
			'Worker',
			class {
				onmessage?: (event: MessageEvent<HighlightResponse>) => void;
				async postMessage({ id, code, language }: HighlightRequest) {
					const tokens = await highlightCode(code, language);
					this.onmessage?.(new MessageEvent('message', { data: { id, tokens } }));
				}
			}
		);

		const first = 'echo "hello"';
		const prefix = `${first}\nSession missing: Unknown session \u{10400}.\n`;

		const commands = [
			{ start: 0, text: first },
			{ start: prefix.length, text: ':' }
		];

		const full = tool({
			name: 'poll_cmd',
			commands,
			summary: `${prefix}:`
		});

		const { props } = transcript(tool({ name: 'poll_cmd', hasMore: true }), full);
		const view = render(<WorkTools {...props} />);

		fireEvent.click(within(view.container).getByRole('button'));

		await waitFor(() => {
			expect(view.container.querySelectorAll('p .shiki')).toHaveLength(2);
		});
		expect(view.container.querySelector('p')?.textContent).toBe(full.summary);

		const highlighted = [...view.container.querySelectorAll('p .shiki')];
		expect(highlighted.map((element) => element.textContent)).toEqual(
			commands.map(({ text }) => text)
		);
		expect(highlighted[1].previousSibling?.textContent).toBe(prefix.slice(first.length));
	});

	it('subscribes to full summary only while expanded and releases it on unmount', () => {
		const row = tool({ hasMore: true });
		const full = tool({ summary: 'Full command\nwith output' });
		const { store, api, update, props } = transcript(row, full);
		const view = render(<WorkTools {...props} />);
		const summary = within(view.container).getByRole('button');
		expect(store.openItem).not.toHaveBeenCalled();

		fireEvent.click(summary);
		expect(store.openItem).toHaveBeenCalledExactlyOnceWith(row.id);
		const firstSignal = api.watchTranscriptItem.mock.calls[0][1].signal;
		expect(firstSignal.aborted).toBe(false);
		expect(view.container.querySelector('p')?.textContent).toBe(full.summary);
		act(() => update({ ...full, summary: 'Live full summary' }, true));
		expect(view.container.querySelector('p')?.textContent).toBe('Live full summary');

		fireEvent.click(summary);
		expect(firstSignal.aborted).toBe(true);
		expect(view.container.querySelector('p')).toBeNull();
		fireEvent.click(summary);
		const secondSignal = api.watchTranscriptItem.mock.calls[1][1].signal;
		expect(secondSignal.aborted).toBe(false);
		view.unmount();
		expect(secondSignal.aborted).toBe(true);
	});

	it('makes visually truncated and multiline summaries expandable', () => {
		let resize = () => {};

		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					resize = callback;
				}
				observe() {}
				disconnect() {}
			}
		);
		const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(0);
		const { store, update, props } = transcript(tool());
		const view = render(<WorkTools {...props} />);
		expect(within(view.container).queryByRole('button')).toBeNull();
		width.mockReturnValue(100);
		act(() => resize());
		expect(within(view.container).getByRole('button').getAttribute('aria-expanded')).toBe('false');
		width.mockReturnValue(0);
		act(() => resize());
		expect(within(view.container).queryByRole('button')).toBeNull();
		act(() => update(tool({ summary: 'first\nsecond' })));
		expect(within(view.container).getByRole('button')).toBeTruthy();
		fireEvent.click(within(view.container).getByRole('button'));
		expect(store.openItem).not.toHaveBeenCalled();
	});

	it('updates just the subscribed row', () => {
		const first = transcript(tool());
		const second = transcript(tool({ id: 'other' }));

		const view = render(
			<>
				<WorkTools {...first.props} />
				<WorkTools {...second.props} />
			</>
		);

		act(() => first.update(tool({ summary: 'Updated summary', status: 'running' })));
		const rows = view.container.querySelectorAll('[data-tool-row]');
		expect(rows[0].textContent).toBe('Server label:Updated summary');
		expect(rows[1].textContent).toBe('Server label:Server summary');
	});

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

	it('renders MCP tool calls with resolved server name and loads arguments and result on expand', () => {
		const preview = tool({
			name: 'service_call',
			label: undefined,
			summary: 'limit=10, query="SELECT 1"',
			hasMore: true,
			mcp: { server: 'built-in:posthog', tool: 'query-run' }
		});

		const full = tool({
			...preview,
			hasMore: false,
			mcp: {
				server: 'built-in:posthog',
				tool: 'query-run',
				arguments: '{\n  "limit": 10,\n  "query": "SELECT 1"\n}',
				result: '{\n  "rows": [[1]]\n}'
			}
		});

		const { store, props } = transcript(preview, full);
		const view = render(<WorkTools {...props} />);
		const button = within(view.container).getByRole('button');
		expect(button.textContent).toContain('PostHog');
		expect(button.textContent).toContain('query-run');
		expect(button.textContent).toContain('limit=10, query="SELECT 1"');
		expect(button.textContent).not.toContain('built-in:');

		fireEvent.click(button);
		expect(store.openItem).toHaveBeenCalledExactlyOnceWith(preview.id);
		expect(view.container.textContent).toContain('Arguments');
		expect(view.container.textContent).toContain('"query": "SELECT 1"');
		expect(view.container.textContent).toContain('Result');
		expect(view.container.textContent).toContain('"rows": [[1]]');
	});

	it('humanizes custom MCP server IDs and labels tool discovery rows', () => {
		const preview = tool({
			name: 'service_describe',
			label: 'Listed Tools',
			summary: '(2 tools)',
			hasMore: true,
			mcp: { server: 'custom:local:work-tracker' }
		});

		const full = tool({
			...preview,
			hasMore: false,
			mcp: {
				server: 'custom:local:work-tracker',
				result: 'list_issues\ncreate_issue'
			}
		});

		const { props } = transcript(preview, full);
		const view = render(<WorkTools {...props} />);
		const button = within(view.container).getByRole('button');
		expect(button.textContent).toContain('Listed Tools:');
		expect(button.textContent).toContain('Work Tracker');
		expect(button.textContent).toContain('(2 tools)');

		fireEvent.click(button);
		expect(view.container.textContent).toContain('Tools');
		expect(view.container.textContent).toContain('list_issues\ncreate_issue');
	});
});
