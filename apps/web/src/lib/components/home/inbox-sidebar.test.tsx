import { act, useState, type ComponentProps } from 'react';
import { fireEvent, render as renderView } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { INBOX_STATES, storedInbox } from '@convex/lib/inboxState';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import type { LinkedPullRequest } from '@convex/lib/validators';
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

const settledOpen = { ...CLOSED_INBOX_SECTIONS, settled: true };

async function render(records: Thread[], initialOpenSections = CLOSED_INBOX_SECTIONS) {
	const input = props(records);
	renderView(<Harness {...input} initialOpenSections={initialOpenSections} />);
	await act(async () => {});

	return input;
}

async function flush() {
	await act(async () => {});
}

it('settles an idle thread', async () => {
	const input = await render([thread()]);
	act(() => {
		document.querySelector<HTMLButtonElement>('[aria-label="Settle Thread"]')!.click();
	});
	await flush();

	expect(input.onChange).toHaveBeenCalledWith(
		expect.objectContaining({ _id: 'thread' }),
		'settled'
	);
	expect(document.querySelector('.inbox-notice')).toBeNull();
});

it('snoozes an unsettled thread until a preset and wakes a snoozed one', async () => {
	const wakeAt = Date.now() + 3 * 3_600_000;
	const snoozed = { ...thread(), _id: fixtureId<'threadRecords'>('snoozed'), title: 'Later' };
	snoozed.inbox = { state: 'snoozed', wakeAt };
	const input = await render([thread(), snoozed]);
	const user = userEvent.setup();

	await user.click(document.querySelector<HTMLButtonElement>('[aria-label="Snooze Thread"]')!);
	await user.click(document.querySelector<HTMLElement>('[role="menuitem"]')!);
	expect(input.onSnooze).toHaveBeenCalledWith(
		expect.objectContaining({ _id: 'thread' }),
		expect.any(Number)
	);

	const heading = [...document.querySelectorAll('button')].find((button) =>
		button.textContent?.startsWith('Snoozed')
	)!;

	expect(heading.getAttribute('aria-expanded')).toBe('false');
	await user.click(heading);
	expect(document.querySelector('#inbox-snoozed-threads')!.textContent).toContain('3h');

	await user.click(document.querySelector<HTMLButtonElement>('[aria-label="Wake Later now"]')!);
	expect(input.onWake).toHaveBeenCalledWith(expect.objectContaining({ _id: 'snoozed' }));
});

it('removes a project from the project filter without filtering by it', async () => {
	const input = { ...props([thread()]), onRemoveProject: vi.fn() };
	const view = renderView(<Harness {...input} />);
	fireEvent.click(view.getByText('All projects', { selector: 'summary span' }));
	fireEvent.click(view.getByRole('button', { name: 'Remove Repository from project list' }));
	expect(input.onRemoveProject).toHaveBeenCalledWith(input.projects[0]);
	expect(input.onFilter).not.toHaveBeenCalled();
});

it('renders simple navigation and a collapsible settled section', async () => {
	const input = await render([thread(), thread(true)]);

	fireEvent.click(document.querySelector('[aria-label="New thread"]')!);
	expect(input.onNew).toHaveBeenCalledOnce();

	const settledHeading = document.querySelector<HTMLButtonElement>(
		'#inbox-settled .inbox-section-heading'
	)!;

	expect(settledHeading.getAttribute('aria-expanded')).toBe('false');
	expect(document.querySelector('#inbox-settled .inbox-row')).toBeNull();
	act(() => {
		settledHeading.click();
	});
	await flush();
	expect(settledHeading.getAttribute('aria-expanded')).toBe('true');
	expect(document.querySelector('#inbox-settled .inbox-row')).toBeTruthy();
});

it('closes an open section once its last thread leaves', async () => {
	const input = props([thread(true)]);
	const view = renderView(<Harness {...input} initialOpenSections={settledOpen} />);
	expect(document.querySelector('#inbox-settled .inbox-row')).toBeTruthy();

	view.rerender(<Harness {...props([thread()])} />);
	await flush();
	view.rerender(<Harness {...props([thread(true)])} />);

	expect(
		document.querySelector('#inbox-settled .inbox-section-heading')?.getAttribute('aria-expanded')
	).toBe('false');
	expect(document.querySelector('#inbox-settled .inbox-row')).toBeNull();
});

it('loads more threads only after the user clicks Show more', async () => {
	const input = props([thread()]);
	const unsettled = input.sections.find((section) => section.state === 'unsettled')!;
	unsettled.canLoadMore = true;
	renderView(<Harness {...input} />);
	await flush();

	const showMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(button) => button.textContent?.trim() === 'Show more'
	)!;

	expect(showMore).toBeTruthy();
	expect(unsettled.loadMore).not.toHaveBeenCalled();
	act(() => {
		showMore.click();
	});
	expect(unsettled.loadMore).toHaveBeenCalledOnce();
});

it('scrolls only the receiving section to the top on arrival, not pagination or reorder', () => {
	vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
	const first = thread();

	const older = {
		...first,
		_id: fixtureId<'threadRecords'>('older'),
		lastMessageAt: first.lastMessageAt - 1
	};

	const saved = { ...thread(true), _id: fixtureId<'threadRecords'>('saved') };
	const newest = { ...thread(), _id: fixtureId<'threadRecords'>('newest') };
	const initial = props([first, saved]);
	initial.sections.find((section) => section.state === 'unsettled')!.canLoadMore = true;
	const view = renderView(<Harness {...initial} initialOpenSections={settledOpen} />);
	const unsettled = document.querySelector('#inbox-unsettled-threads')!;
	const settled = document.querySelector('#inbox-settled-threads')!;
	unsettled.scrollTop = 80;
	settled.scrollTop = 40;

	view.rerender(<Harness {...props([first, older, saved])} />);
	expect(unsettled.scrollTop).toBe(80);
	view.rerender(<Harness {...props([older, first, saved])} />);
	expect(unsettled.scrollTop).toBe(80);

	const fullPage = props([newest, older, first, saved]);
	fullPage.sections.find((section) => section.state === 'unsettled')!.canLoadMore = true;
	view.rerender(<Harness {...fullPage} />);
	expect(unsettled.scrollTop).toBe(0);
	expect(settled.scrollTop).toBe(40);

	unsettled.scrollTop = 60;
	const archived = { ...newest, archivedAt: Date.now() };

	const backfill = {
		...older,
		_id: fixtureId<'threadRecords'>('backfill'),
		lastMessageAt: older.lastMessageAt - 1
	};

	view.rerender(<Harness {...props([archived, older, first, backfill, saved])} />);
	expect(unsettled.scrollTop).toBe(60);
	expect(settled.scrollTop).toBe(0);

	view.rerender(<Harness {...props([newest])} search="new" />);
	expect(unsettled.scrollTop).toBe(60);
	view.rerender(<Harness {...props([older])} search="old" />);
	expect(unsettled.scrollTop).toBe(60);
});

it('scrolls Snoozed when a previously unseen thread arrives after the first wake time', () => {
	const snoozed = (id: string, wakeAt: number) => ({
		...thread(),
		_id: fixtureId<'threadRecords'>(id),
		inbox: { state: 'snoozed' as const, wakeAt }
	});

	const first = snoozed('first', 1000);
	const last = snoozed('last', 3000);
	const preview = props([first, last]);
	preview.sections.find((section) => section.state === 'snoozed')!.canLoadMore = true;
	const snoozedOpen = { ...CLOSED_INBOX_SECTIONS, snoozed: true };
	const view = renderView(<Harness {...preview} initialOpenSections={snoozedOpen} />);
	const list = document.querySelector('#inbox-snoozed-threads')!;
	list.scrollTop = 80;
	view.rerender(<Harness {...props([first, snoozed('middle', 2000)])} />);
	expect(list.scrollTop).toBe(0);
});

it('starts a new thread with Alt+N', async () => {
	const input = await render([]);

	act(() => {
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyL', altKey: true }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyN', altKey: true }));
	});

	expect(input.onNew).toHaveBeenCalledTimes(2);
});

const linkedPr = (
	number: number,
	state: LinkedPullRequest['state'],
	repository = 'github.com/acme/widgets'
): LinkedPullRequest => ({ repository, number, state, title: `Change ${number}` });

it('opens a single linked PR in a new tab without opening the thread', async () => {
	const input = await render([{ ...thread(), pullRequests: [linkedPr(12, 'open')] }]);
	const user = userEvent.setup();
	const link = document.querySelector<HTMLAnchorElement>('a.inbox-pr-button')!;

	expect(link.textContent).toBe('#12');
	expect(link.getAttribute('aria-label')).toBe('Open PR #12: Change 12');
	expect(link.getAttribute('href')).toBe('https://github.com/acme/widgets/pull/12');
	expect(link.getAttribute('target')).toBe('_blank');
	expect(link.closest('button')).toBeNull();
	link.addEventListener('click', (event) => event.preventDefault());
	await user.click(link);
	expect(input.onSelect).not.toHaveBeenCalled();
});

it('keeps the PR button in place when a rename commits on blur', async () => {
	const input = await render([{ ...thread(), pullRequests: [linkedPr(12, 'open')] }]);
	const link = document.querySelector('.inbox-pr-button')!;

	await userEvent.setup().dblClick(document.querySelector('.inbox-row-open')!);
	await flush();
	const renameInput = document.querySelector('[aria-label="Rename thread"]')!;

	fireEvent.change(renameInput, { target: { value: 'Updated thread' } });
	fireEvent.blur(renameInput);
	await flush();

	expect(input.onRename).toHaveBeenCalledWith(
		expect.objectContaining({ _id: 'thread' }),
		'Updated thread'
	);
	expect(document.querySelector('.inbox-pr-button')).toBe(link);
});

it('lists several linked PRs, newest first, in a dashboard beside one button', async () => {
	const input = await render([
		{
			...thread(),
			pullRequests: [
				linkedPr(3, 'closed'),
				linkedPr(7, 'merged'),
				linkedPr(12, 'open', 'github.com/acme/site')
			]
		}
	]);

	const user = userEvent.setup();

	const button = document.querySelector<HTMLButtonElement>('button.inbox-pr-button')!;

	expect(document.querySelectorAll('.inbox-pr-button')).toHaveLength(1);
	expect(button.textContent).toBe('3');
	expect(button.getAttribute('aria-label')).toBe('3 linked PRs: 1 open, 1 merged, 1 closed');

	await user.click(button);
	const dashboard = document.querySelector<HTMLElement>('[role="dialog"]')!;

	expect(input.onSelect).not.toHaveBeenCalled();
	expect(button.getAttribute('aria-expanded')).toBe('true');
	expect(document.activeElement).toBe(dashboard);
	expect(
		[...dashboard.querySelectorAll('a')].map((item) => [
			item.getAttribute('href'),
			item.getAttribute('target'),
			item.textContent
		])
	).toEqual([
		['https://github.com/acme/site/pull/12', '_blank', 'Change 12Openacme/site#12'],
		['https://github.com/acme/widgets/pull/7', '_blank', 'Change 7Mergedacme/widgets#7'],
		['https://github.com/acme/widgets/pull/3', '_blank', 'Change 3Closedacme/widgets#3']
	]);

	await user.keyboard('{ArrowDown}');
	expect(document.activeElement?.textContent).toContain('Change 12');
	await user.keyboard('{Escape}');
	expect(document.querySelector('[role="dialog"]')).toBeNull();
	expect(document.activeElement).toBe(button);

	await user.click(button);
	await user.click(document.querySelector('.inbox-row-meta')!);
	expect(document.querySelector('[role="dialog"]')).toBeNull();
});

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

it.each([
	{ status: 'queued', label: 'Starting', className: 'inbox-working' },
	{ status: 'running', label: 'Working', className: 'inbox-working' },
	{ status: 'failed', label: 'Failed', className: 'inbox-attention' }
] satisfies { status: ThreadStatus; label: string; className: string }[])(
	'shows the $label thread status beside the project, including while renaming',
	async ({ status, label, className }) => {
		await render([thread(false, status)]);
		const badge = document.querySelector(`.inbox-row-meta .inbox-status.${className}`);

		expect(badge?.textContent).toBe(label);
		expect(document.querySelector('.inbox-row-meta')?.textContent).toBe(`Repository${label}`);

		await userEvent.setup().dblClick(document.querySelector('.inbox-row-open')!);
		await flush();

		expect(document.querySelector('[aria-label="Rename thread"]')).toBeTruthy();
		expect(document.querySelector('.inbox-row-meta .inbox-status')?.textContent).toBe(label);
	}
);

it('shows Needs input instead of Working while a question waits for an answer', async () => {
	treeSummaries.set('thread', {
		descendantCount: 0,
		anyActive: true,
		descendantsActive: false,
		waitingForInput: true,
		workingDescendantCount: 0
	});
	await render([thread(false, 'running')]);

	expect(document.querySelector('.inbox-row-meta .inbox-status')?.textContent).toBe('Needs input');
});

it('filters the project picker and selects one project', async () => {
	const input = await render([thread()]);
	act(() => {
		document.querySelector<HTMLDetailsElement>('details')!.open = true;
	});
	const search = document.querySelector<HTMLInputElement>('.inbox-project-search input')!;
	expect(search.placeholder).toBe('Search projects');
	fireEvent.change(search, { target: { value: 'repo' } });
	const options = [...document.querySelectorAll<HTMLButtonElement>('.inbox-project-option')];
	const project = options.find((button) => button.textContent?.trim() === 'Repository')!;

	expect(options.some((button) => button.textContent?.trim() === 'Other project')).toBe(false);
	act(() => {
		project.click();
	});
	expect(input.onFilter).toHaveBeenCalledWith(['repo']);
});

it('requests title regeneration for the right-clicked thread and closes the menu', async () => {
	const record = thread();
	const input = await render([record]);

	fireEvent.contextMenu(document.querySelector('.inbox-row')!);

	const action = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
		(button) => button.textContent?.trim() === 'Regenerate thread title'
	)!;

	fireEvent.click(action);
	await flush();

	expect(input.onRegenerateTitle).toHaveBeenCalledExactlyOnceWith(record);
	expect(document.querySelector('.inbox-context-menu')).toBeNull();
	expect(input.onRename).not.toHaveBeenCalled();
});

it('moves the right-clicked thread to the project chosen in the menu', async () => {
	const record = thread();
	const input = await render([record]);

	fireEvent.contextMenu(document.querySelector('.inbox-row')!);
	fireEvent.click(
		[...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
			(button) => button.textContent?.trim() === 'Move to project'
		)!
	);
	fireEvent.click(
		document.querySelector<HTMLButtonElement>('.inbox-context-menu [aria-label="Other project"]')!
	);
	await flush();

	expect(input.onMove).toHaveBeenCalledExactlyOnceWith(
		record,
		expect.objectContaining({ repositoryKey: 'other' })
	);
	expect(document.querySelector('.inbox-context-menu')).toBeNull();
});

it('deletes the right-clicked thread after confirmation', async () => {
	const record = thread();
	const input = await render([record]);

	fireEvent.contextMenu(document.querySelector('.inbox-row')!);
	fireEvent.click(
		[...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
			(button) => button.textContent?.trim() === 'Delete'
		)!
	);

	expect(input.onDelete).not.toHaveBeenCalled();

	fireEvent.click(
		[...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
			(button) => button.textContent === 'Delete'
		)!
	);
	await flush();

	expect(input.onDelete).toHaveBeenCalledExactlyOnceWith(record);
	expect(document.querySelector('dialog')).toBeNull();
});

it('disables title regeneration when mutations are unavailable', async () => {
	const input = props([thread()]);
	input.mutationsEnabled = false;
	renderView(<Harness {...input} />);
	await flush();

	fireEvent.contextMenu(document.querySelector('.inbox-row')!);

	const action = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
		(button) => button.textContent?.trim() === 'Regenerate thread title'
	)!;

	expect(action.disabled).toBe(true);
});

it('reports a title regeneration failure in the sidebar', async () => {
	const input = props([thread()]);
	input.onRegenerateTitle.mockRejectedValue(new Error('Generation unavailable'));
	renderView(<Harness {...input} />);
	await flush();

	fireEvent.contextMenu(document.querySelector('.inbox-row')!);

	const action = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
		(button) => button.textContent?.trim() === 'Regenerate thread title'
	)!;

	fireEvent.click(action);
	await flush();

	expect(document.querySelector('.inbox-notice')?.textContent).toContain('Generation unavailable');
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

it('renames a thread inline', async () => {
	const input = await render([thread()]);
	act(() => {
		document
			.querySelector('.inbox-row')!
			.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }));
	});
	await flush();

	const renameAction = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
		(action) => action.textContent?.trim() === 'Rename'
	)!;

	act(() => {
		renameAction.click();
	});
	await flush();
	const renameInput = document.querySelector<HTMLInputElement>('[aria-label="Rename thread"]')!;
	expect(renameInput.closest('.inbox-row')).toBeTruthy();
	expect(document.querySelector('dialog')).toBeNull();
	fireEvent.change(renameInput, { target: { value: 'Updated thread' } });
	fireEvent.submit(renameInput.closest('form')!);
	await flush();

	expect(input.onRename).toHaveBeenCalledWith(
		expect.objectContaining({ _id: 'thread' }),
		'Updated thread'
	);
});

it('unsettles a settled thread', async () => {
	const input = await render([thread(true)], settledOpen);

	const unsettleButton = document.querySelector<HTMLButtonElement>(
		'[aria-label="Unsettle Thread"]'
	)!;

	expect(unsettleButton.querySelector('.lucide-rotate-ccw')).toBeTruthy();
	act(() => {
		unsettleButton.click();
	});
	await flush();

	expect(input.onChange).toHaveBeenCalledWith(
		expect.objectContaining({ _id: 'thread' }),
		'unsettled'
	);
	expect(document.querySelector('.inbox-notice')).toBeNull();
});

it('shows a failed settle', async () => {
	const input = await render([thread()]);
	input.onChange.mockRejectedValue(new Error('Changed elsewhere'));
	act(() => {
		document.querySelector<HTMLButtonElement>('[aria-label="Settle Thread"]')!.click();
	});
	await flush();
	await flush();

	expect(document.querySelector('.inbox-notice')?.textContent).toContain('Changed elsewhere');
});

function childThread(id: string, title: string, status: ThreadStatus = 'completed'): Thread {
	return {
		...thread(false, status),
		_id: fixtureId<'threadRecords'>(id),
		title,
		parentThreadId: fixtureId<'threadRecords'>('thread')
	};
}

it('expands subagents from the count without selecting the thread', async () => {
	treeSummaries.set('thread', {
		descendantCount: 5,
		anyActive: true,
		descendantsActive: true,
		waitingForInput: false,
		workingDescendantCount: 5
	});
	const input = props([thread()]);
	const view = renderView(<Harness {...input} />);
	await flush();

	const expansion = document.querySelector<HTMLButtonElement>('.inbox-subagents')!;

	const main = document.querySelector<HTMLButtonElement>('.inbox-row-open')!;

	const badge = expansion.querySelector<HTMLElement>('.inbox-row-subagents')!;

	expect(badge.textContent).toBe('5');
	expect(expansion.closest('.inbox-row')).toBe(main.closest('.inbox-row'));
	expect(main.contains(expansion)).toBe(false);
	expect(expansion.getAttribute('aria-expanded')).toBe('false');
	expect(
		view.getByRole('button', { name: 'Expand subagents of Thread: 5 subagents · Working' })
	).toBe(expansion);
	expect(document.querySelector('.inbox-children')).toBeNull();
	expect(input.resolveChildren).not.toHaveBeenCalled();

	act(() => {
		badge.click();
	});

	expect(input.expansion.expand).toHaveBeenCalledWith('thread');
	expect(input.onSelect).not.toHaveBeenCalled();
	view.rerender(<Harness {...input} />);
	expect(expansion.getAttribute('aria-expanded')).toBe('true');
	expect(
		view.getByRole('button', { name: 'Collapse subagents of Thread: 5 subagents · Working' })
	).toBe(expansion);
	expect(document.querySelector('.inbox-children')).toBeTruthy();
	act(() => {
		fireEvent.click(expansion);
	});
	expect(input.expansion.collapse).toHaveBeenCalledWith('thread');
	expect(input.onSelect).not.toHaveBeenCalled();
	view.rerender(<Harness {...input} />);
	expect(expansion.getAttribute('aria-expanded')).toBe('false');
	expect(document.querySelector('.inbox-children')).toBeNull();
	act(() => {
		fireEvent.click(expansion);
	});
	expect(input.expansion.expand).toHaveBeenCalledWith('thread');
	expect(input.expansion.expand).toHaveBeenCalledTimes(2);
	expect(input.onSelect).not.toHaveBeenCalled();
	act(() => {
		main.click();
	});
	expect(input.onSelect).toHaveBeenCalledWith(expect.objectContaining({ _id: 'thread' }));
});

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

it('shows the model without a subagent control when there are no descendants', async () => {
	treeSummaries.set('thread', {
		descendantCount: 1,
		anyActive: false,
		descendantsActive: false,
		waitingForInput: false,
		workingDescendantCount: 0
	});
	const oneChild = props([thread()]);
	const oneChildView = renderView(<Harness {...oneChild} />);
	await flush();

	const badge = document.querySelector('.inbox-row-subagents')!;

	expect(badge.textContent).toBe('1');

	treeSummaries.set('thread', {
		descendantCount: 0,
		anyActive: false,
		descendantsActive: false,
		waitingForInput: false,
		workingDescendantCount: 0
	});
	oneChildView.unmount();
	renderView(<Harness {...props([thread()])} />);
	await flush();

	expect(document.querySelector('.inbox-subagents')).toBeNull();
	expect(document.querySelector('.inbox-row-footer')?.textContent).toContain('Model Name');
});

it('renders and selects nested children with increasing indentation', async () => {
	const child = childThread('child', 'Child thread');

	const grandchild = {
		...childThread('grandchild', 'Grandchild thread'),
		parentThreadId: fixtureId<'threadRecords'>('child')
	};

	treeSummaries.set('thread', {
		descendantCount: 2,
		anyActive: false,
		descendantsActive: false,
		waitingForInput: false,
		workingDescendantCount: 0
	});
	treeSummaries.set('child', {
		descendantCount: 1,
		anyActive: false,
		descendantsActive: false,
		waitingForInput: false,
		workingDescendantCount: 0
	});

	const input = props([thread()]);
	input.expansion = expansionStub(['thread', 'child']);
	input.resolveChildren = childrenResolverStub({ thread: [child], child: [grandchild] });
	renderView(<NavigationHarness {...input} />);
	await flush();

	const expansionRows = [...document.querySelectorAll<HTMLButtonElement>('button.inbox-subagents')];

	expect(
		expansionRows.map(
			(row) => row.closest('.inbox-row')?.querySelector('.inbox-row-subagents')?.textContent
		)
	).toEqual(['2', '1']);
	expect(expansionRows.every((row) => row.getAttribute('aria-expanded') === 'true')).toBe(true);

	const titles = [...document.querySelectorAll('.inbox-row-title')].map((row) => row.textContent);

	expect(titles).toEqual(['Thread', 'Child thread', 'Grandchild thread']);

	const childRow = [...document.querySelectorAll<HTMLElement>('.inbox-row')].find(
		(row) => row.getAttribute('aria-label') === 'Child thread'
	)!;

	const grandchildRow = [...document.querySelectorAll<HTMLElement>('.inbox-row')].find(
		(row) => row.getAttribute('aria-label') === 'Grandchild thread'
	)!;

	expect(Number(childRow.style.marginLeft.replace('px', ''))).toBeGreaterThan(0);
	expect(Number(grandchildRow.style.marginLeft.replace('px', ''))).toBeGreaterThan(
		Number(childRow.style.marginLeft.replace('px', ''))
	);
	const childMain = grandchildRow.querySelector<HTMLButtonElement>('.inbox-row-open')!;

	act(() => {
		childMain.click();
	});
	await flush();

	expect(childMain.getAttribute('aria-current')).toBe('page');
	expect(childMain.closest('.inbox-row-selected')).toBeTruthy();
});

it('hides settle and unsettle controls for child threads', async () => {
	const child = childThread('child', 'Child thread');
	treeSummaries.set('thread', {
		descendantCount: 1,
		anyActive: false,
		descendantsActive: false,
		waitingForInput: false,
		workingDescendantCount: 0
	});

	const input = props([thread()]);
	input.expansion = expansionStub(['thread']);
	input.resolveChildren = childrenResolverStub({ thread: [child] });
	renderView(<Harness {...input} />);
	await flush();

	const childRow = [...document.querySelectorAll<HTMLElement>('.inbox-row')].find(
		(row) => row.getAttribute('aria-label') === 'Child thread'
	)!;

	expect(childRow.querySelector('[aria-label^="Settle"]')).toBeNull();
	expect(childRow.querySelector('[aria-label^="Unsettle"]')).toBeNull();

	act(() => {
		childRow.dispatchEvent(
			new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
		);
	});
	await flush();

	const actions = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

	expect(actions.map((action) => action.textContent?.trim())).toEqual([
		'Rename',
		'Regenerate thread title',
		'Copy thread ID'
	]);
});

it.each([
	{
		status: 'completed',
		descendantCount: 2,
		descendantsActive: true,
		badge: '2'
	},
	{
		status: 'running',
		descendantCount: 2,
		descendantsActive: false,
		badge: '2'
	},
	{ status: 'running', descendantCount: 0, descendantsActive: false, badge: undefined },
	{ status: 'queued', descendantCount: 0, descendantsActive: false, badge: undefined }
] satisfies {
	status: ThreadStatus;
	descendantCount: number;
	descendantsActive: boolean;
	badge: string | undefined;
}[])(
	'blocks settling a $status root with descendant activity $descendantsActive',
	async ({ status, descendantCount, descendantsActive, badge }) => {
		if (descendantCount) {
			treeSummaries.set('thread', {
				descendantCount,
				anyActive: true,
				descendantsActive,
				waitingForInput: false,
				workingDescendantCount: descendantsActive ? descendantCount : 0
			});
		}

		await render([thread(false, status)]);
		expect(document.querySelector('.inbox-row-subagents')?.textContent).toBe(badge);
		expect(document.querySelector('.inbox-row-subagents.inbox-working') !== null).toBe(
			descendantsActive
		);
		expect(
			document.querySelector<HTMLButtonElement>('[aria-label="Settle Thread"]')?.disabled
		).toBe(true);
		fireEvent.contextMenu(document.querySelector('.inbox-row')!);
		await flush();

		const settle = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
			(button) => button.textContent?.trim() === 'Settle'
		)!;

		expect(settle.disabled).toBe(true);
	}
);

it('clears the thread search with Escape or the clear button', async () => {
	const input = { ...props([thread()]), search: 'rover' };
	const view = renderView(<Harness {...input} />);
	const search = view.getByRole('searchbox', { name: 'Search threads' });
	expect(search).toHaveProperty('value', 'rover');
	fireEvent.change(search, { target: { value: 'rovers' } });
	expect(input.onSearchChange).toHaveBeenLastCalledWith('rovers');
	fireEvent.keyDown(search, { key: 'Escape' });
	expect(input.onSearchChange).toHaveBeenLastCalledWith('');
	input.onSearchChange.mockClear();
	fireEvent.click(view.getByRole('button', { name: 'Clear search' }));
	expect(input.onSearchChange).toHaveBeenCalledWith('');
	expect(document.activeElement).toBe(search);
});

it('explains when a search matches nothing', async () => {
	const input = { ...props([]), search: ' rover ' };
	const view = renderView(<Harness {...input} />);
	expect(view.getByRole('status').textContent).toBe('No threads match your search.');
});
