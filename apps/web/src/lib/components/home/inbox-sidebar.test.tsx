import { act, useState, type ComponentProps } from 'react';
import { fireEvent, render as renderView } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { INBOX_STATES, storedInbox } from '@convex/lib/inboxState';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import InboxSidebar, { type SidebarChildrenResolver } from './inbox-sidebar';
import { CLOSED_INBOX_SECTIONS, type OpenInboxSections } from '$lib/project/inbox';
import type {
	ThreadTreeSummary,
	ThreadTreeSummaryRead,
	UseExpandedThreads
} from '$lib/project/useThreadTree';

const treeSummaries = new Map<string, ThreadTreeSummary>();

const readTreeSummary: ThreadTreeSummaryRead = ({ threadId }) =>
	threadId ? treeSummaries.get(threadId) : undefined;

type SidebarProps = Omit<
	ComponentProps<typeof InboxSidebar>,
	'openSections' | 'onOpenSectionsChange'
>;

type Thread = Doc<'threadRecords'>;

function expansionStub(initial: string[] = []): UseExpandedThreads {
	const expanded = new Set(initial);

	return {
		isExpanded: (threadId: Id<'threadRecords'>) => expanded.has(threadId),
		expand: vi.fn((threadId: Id<'threadRecords'>) => {
			expanded.add(threadId);
		}),
		revealAncestors: vi.fn(),
		registerChildren: vi.fn(),
		collapse: vi.fn((threadId: Id<'threadRecords'>) => {
			expanded.delete(threadId);
		})
	};
}

function childrenResolverStub(childrenByParent: Record<string, Thread[]> = {}) {
	return vi.fn<SidebarChildrenResolver>(({ threadId, renderRows }) =>
		renderRows(childrenByParent[threadId] ?? [])
	);
}

beforeEach(() => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
	vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
	localStorage.clear();
	treeSummaries.clear();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

type ThreadStatus = Thread['status'];

function thread(settled = false, status: ThreadStatus = 'completed') {
	const record: Thread = {
		_id: fixtureId<'threadRecords'>('thread'),
		_creationTime: 1,
		completionProvider: 'spikonado',
		userId: 'alice',
		repositoryKey: 'repo',
		selectedModel: 'model',
		reasoningEffort: 'high' as const,
		serviceTier: 'standard',
		title: 'Thread',
		lastMessageAt: Date.now(),
		status
	};

	if (settled) record.archivedAt = Date.now();

	return record;
}

function props(records: Thread[]) {
	return {
		sections: INBOX_STATES.map((state) => ({
			state,
			rows: records.filter((row) => storedInbox(row).state === state),
			loading: false,
			canLoadMore: false,
			loadMore: vi.fn()
		})),
		projects: [
			{ repositoryKey: 'repo', displayName: 'Repository', workspacePath: '/repo' },
			{ repositoryKey: 'other', displayName: 'Other project', workspacePath: '/other' }
		],
		models: [{ id: 'model', label: 'Model Name', provider: 'openai' }],
		selectedProjects: [],
		search: '',
		onSearchChange: vi.fn(),
		currentThreadId: null,
		signedInUserId: null,
		localApi: null,
		mutationsEnabled: true,
		theme: 'dark' as const,
		onThemeChange: vi.fn(),
		onFilter: vi.fn(),
		onSelect: vi.fn(),
		onNew: vi.fn(),
		onAddProject: vi.fn(),
		onSettings: vi.fn(),
		onClose: vi.fn(),
		onChange: vi.fn().mockResolvedValue(undefined),
		onSnooze: vi.fn().mockResolvedValue(undefined),
		onWake: vi.fn().mockResolvedValue(undefined),
		onRename: vi.fn().mockResolvedValue(undefined),
		onRegenerateTitle: vi.fn().mockResolvedValue(undefined),
		onMove: vi.fn().mockResolvedValue(undefined),
		onDelete: vi.fn().mockResolvedValue(undefined),
		expansion: expansionStub(),
		resolveChildren: childrenResolverStub(),
		readTreeSummary
	};
}

function Harness({
	initialOpenSections = CLOSED_INBOX_SECTIONS,
	...input
}: SidebarProps & { initialOpenSections?: OpenInboxSections }) {
	const [openSections, setOpenSections] = useState(initialOpenSections);

	const [client] = useState(() => new ConvexTestClient());

	return (
		<ConvexTestProvider client={client}>
			<InboxSidebar {...input} openSections={openSections} onOpenSectionsChange={setOpenSections} />
		</ConvexTestProvider>
	);
}

function NavigationHarness(input: SidebarProps) {
	const [currentThreadId, setCurrentThreadId] = useState<Id<'threadRecords'> | null>(null);

	return (
		<Harness
			{...input}
			currentThreadId={currentThreadId}
			onSelect={(record) => setCurrentThreadId(record._id)}
		/>
	);
}

async function flush() {
	await act(async () => {});
}

it('keeps thread rows styled when selection moves by click and keyboard', async () => {
	const first = thread();

	const second = {
		...thread(),
		_id: fixtureId<'threadRecords'>('second-thread'),
		title: 'Second thread'
	};

	const input = props([first, second]);
	const user = userEvent.setup();

	renderView(<NavigationHarness {...input} />);
	const buttons = [...document.querySelectorAll<HTMLButtonElement>('.inbox-row-open')];

	function expectSelected(button: HTMLButtonElement) {
		expect(button.getAttribute('aria-current')).toBe('page');
		expect(button.closest('.inbox-row.inbox-row-selected')).toBeTruthy();
		expect(document.querySelectorAll('.inbox-row')).toHaveLength(2);
		expect(document.querySelectorAll('.inbox-row-selected')).toHaveLength(1);
	}

	await user.click(buttons[0]);
	expectSelected(buttons[0]);
	await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
	expectSelected(buttons[1]);
	await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
	expectSelected(buttons[0]);
	await user.click(buttons[1]);
	expectSelected(buttons[1]);
});

it('holds off renaming a thread until its title regeneration finishes', async () => {
	const other = { ...thread(), _id: fixtureId<'threadRecords'>('other-thread') };
	const input = props([thread(), other]);
	let finish = () => {};

	input.onRegenerateTitle.mockReturnValue(
		new Promise<void>((resolve) => {
			finish = resolve;
		})
	);
	renderView(<Harness {...input} />);
	await flush();

	const menuAction = (label: string, row = 0) => {
		fireEvent.contextMenu(document.querySelectorAll('.inbox-row')[row]!);

		return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
			(button) => button.textContent?.trim() === label
		)!;
	};

	fireEvent.click(menuAction('Regenerate thread title'));
	await flush();
	expect(menuAction('Rename').disabled).toBe(true);
	expect(menuAction('Rename', 1).disabled).toBe(false);

	await act(async () => finish());
	expect(menuAction('Rename').disabled).toBe(false);
});

it('commits a rename once when Enter and blur both fire before it settles', async () => {
	const input = props([thread()]);
	input.onRename.mockReturnValue(new Promise<void>(() => {}));
	renderView(<Harness {...input} />);
	await flush();

	fireEvent.dblClick(document.querySelector('.inbox-row-open')!);
	const renameInput = document.querySelector<HTMLInputElement>('[aria-label="Rename thread"]')!;
	fireEvent.change(renameInput, { target: { value: 'Updated thread' } });
	act(() => {
		renameInput.closest('form')!.requestSubmit();
		renameInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
	});

	expect(input.onRename).toHaveBeenCalledOnce();
});

function childThread(id: string, title: string, status: ThreadStatus = 'completed'): Thread {
	return {
		...thread(false, status),
		_id: fixtureId<'threadRecords'>(id),
		title,
		parentThreadId: fixtureId<'threadRecords'>('thread')
	};
}

it('shows only the working count for mixed descendant statuses', async () => {
	treeSummaries.set('thread', {
		descendantCount: 9,
		anyActive: true,
		descendantsActive: true,
		waitingForInput: false,
		workingDescendantCount: 2
	});
	const input = props([thread()]);
	const view = renderView(<Harness {...input} />);
	await flush();

	const rows = [...document.querySelectorAll('.inbox-row-subagents')];
	expect(document.querySelector('.inbox-row-subagents.inbox-working')?.textContent).toBe('2');
	expect(document.querySelector('.inbox-row-subagents.inbox-attention')).toBeNull();
	expect(
		view
			.getByRole('button', {
				name: 'Expand subagents of Thread: 2 subagents · Working'
			})
			.getAttribute('aria-expanded')
	).toBe('false');

	act(() => {
		fireEvent.click(rows[0]);
	});
	expect(input.expansion.expand).toHaveBeenCalledWith('thread');
	expect(input.onSelect).not.toHaveBeenCalled();

	treeSummaries.set('thread', {
		descendantCount: 9,
		anyActive: true,
		descendantsActive: true,
		waitingForInput: false,
		workingDescendantCount: 3
	});
	view.rerender(<Harness {...input} />);
	expect(
		[...document.querySelectorAll('.inbox-row-subagents')].map((row) => row.textContent)
	).toEqual(['3']);
});

it('shows active trees without working subagents as waiting', async () => {
	treeSummaries.set('thread', {
		descendantCount: 2,
		anyActive: true,
		descendantsActive: true,
		waitingForInput: false,
		workingDescendantCount: 0
	});
	const input = props([thread()]);
	input.resolveChildren = childrenResolverStub({
		thread: [
			childThread('child-a', 'Child A', 'queued'),
			childThread('child-b', 'Child B', 'queued')
		]
	});
	const view = renderView(<Harness {...input} />);
	await flush();

	const expansion = view.getByRole('button', {
		name: 'Expand subagents of Thread: 2 subagents · Waiting'
	});

	expect(
		[...document.querySelectorAll('.inbox-row-subagents')].map((row) => row.textContent)
	).toEqual(['2']);
	expect(document.querySelector('.inbox-children')).toBeNull();

	act(() => {
		fireEvent.click(expansion);
	});
	expect(input.expansion.expand).toHaveBeenCalledWith('thread');
	expect(input.onSelect).not.toHaveBeenCalled();

	view.rerender(<Harness {...input} />);
	expect(expansion.getAttribute('aria-expanded')).toBe('true');
	expect([...document.querySelectorAll('.inbox-row-title')].map((row) => row.textContent)).toEqual([
		'Thread',
		'Child A',
		'Child B'
	]);
});
