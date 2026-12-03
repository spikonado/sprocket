import { act, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { expect, it, vi } from 'vitest';
import SidePanel from './side-panel';
import { useArtifactPanel } from '$lib/home/artifact-panel';

const artifact = {
	key: 'notes',
	title: 'Notes',
	artifactType: 'markdown'
} as const;

const streamed = { text: '', listeners: new Set<() => void>() };

function subscribeStreamed(listener: () => void) {
	streamed.listeners.add(listener);

	return () => streamed.listeners.delete(listener);
}

function Streamed() {
	return useSyncExternalStore(subscribeStreamed, () => streamed.text);
}

function Harness({ transcript = 'Thread transcript' }: { transcript?: string }) {
	const panel = useArtifactPanel();

	return (
		<SidePanel
			panel={panel}
			transcript={
				<p>
					{transcript}
					<Streamed />
				</p>
			}
			artifacts={[artifact]}
			artifactContents={new Map([[artifact.key, { status: 'ready', content: '# Notes' }]])}
			browserApi={null}
			filesApi={null}
			onOpenFullscreen={vi.fn()}
		/>
	);
}

it('keeps each tab open with its own view and switches between them', () => {
	const { rerender } = render(<Harness />);
	expect(screen.getByRole('tabpanel', { name: 'Thread' }).textContent).toBe('Thread transcript');

	fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
	expect(document.activeElement).toBe(screen.getByRole('tabpanel', { name: 'Artifacts' }));
	fireEvent.click(screen.getByText('Notes'));

	fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Browser' }));
	expect(document.activeElement).toBe(screen.getByRole('tabpanel', { name: 'Browser' }));
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
		'Thread',
		'Notes',
		'Browser'
	]);

	fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
	expect(screen.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected')).toBe('true');
	expect(screen.getByRole('tabpanel', { name: 'Notes' })).toBeTruthy();
	expect(screen.getByText('Thread transcript').closest('section')?.hidden).toBe(true);
	expect(
		document.getElementById(
			screen.getByRole('tab', { name: 'Browser' }).getAttribute('aria-controls')!
		)?.childElementCount
	).toBe(0);

	rerender(<Harness transcript="Updated transcript" />);
	act(() => {
		streamed.text = ' streamed';

		for (const listener of streamed.listeners) listener();
	});
	expect(screen.getByText('Thread transcript').closest('section')?.hidden).toBe(true);

	fireEvent.keyDown(screen.getByRole('tab', { name: 'Notes' }), { key: 'ArrowRight' });
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' }));
	fireEvent.keyDown(screen.getByRole('tab', { name: 'Browser' }), { key: 'ArrowRight' });
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Thread' }));
	expect(screen.getByRole('tabpanel', { name: 'Thread' }).textContent).toBe(
		'Updated transcript streamed'
	);

	fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
	fireEvent.click(screen.getByRole('button', { name: 'Close Notes tab' }));
	fireEvent(
		screen.getByRole('tab', { name: 'Thread' }),
		new MouseEvent('auxclick', { bubbles: true, button: 1 })
	);
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Thread', 'Browser']);
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' }));
});

it('splits panes right and down, each with its own tabs, and closes empty panes', () => {
	render(<Harness />);
	fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	expect(screen.getAllByRole('separator', { name: 'Resize panes side by side' })).toHaveLength(1);

	const [, right] = screen.getAllByRole('tablist');
	expect(right!.textContent).toBe('New tab');
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Browser' }));
	expect(screen.getAllByRole('tabpanel')).toHaveLength(2);

	fireEvent.click(screen.getAllByRole('button', { name: 'Split down' })[1]!);
	expect(screen.getAllByRole('tablist')).toHaveLength(3);
	expect(screen.getByRole('separator', { name: 'Resize stacked panes' })).toBeTruthy();

	fireEvent.click(screen.getByRole('button', { name: 'Close New tab tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Close Browser tab' }));
	expect(screen.getAllByRole('tablist')).toHaveLength(1);
	expect(screen.queryByRole('separator')).toBeNull();
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Thread']);
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Thread' }));
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
	return {
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		x: left,
		y: top,
		toJSON: () => ({})
	};
}

it('reorders tabs, splits panes on edge drops, moves tabs across panes, and cancels on Escape', () => {
	const { container } = render(<Harness />);
	fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Browser' }));
	fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Files' }));

	const paneEl = container.querySelector<HTMLElement>('[data-side-panel-pane]')!;
	const headerEl = container.querySelector<HTMLElement>('[data-side-panel-header]')!;
	paneEl.getBoundingClientRect = () => rect(0, 0, 800, 600);
	headerEl.getBoundingClientRect = () => rect(0, 0, 800, 40);

	const assignTabRects = (root: ParentNode, startX = 0) => {
		for (const [index, el] of [
			...root.querySelectorAll<HTMLElement>('[data-side-panel-tab]')
		].entries()) {
			el.getBoundingClientRect = () => rect(startX + index * 100, 0, 100, 40);
		}
	};

	assignTabRects(headerEl);

	const filesTab = screen.getByRole('tab', { name: 'Files' });
	fireEvent.pointerDown(filesTab, { button: 0, pointerId: 1, clientX: 250, clientY: 20 });
	fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 20 });
	fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 20 });
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
		'Files',
		'Thread',
		'Browser'
	]);

	assignTabRects(headerEl);
	fireEvent.pointerDown(screen.getByRole('tab', { name: 'Browser' }), {
		button: 0,
		pointerId: 2,
		clientX: 250,
		clientY: 20
	});
	fireEvent.pointerMove(window, { pointerId: 2, clientX: 20, clientY: 20 });
	fireEvent.keyDown(window, { key: 'Escape' });
	fireEvent.pointerUp(window, { pointerId: 2, clientX: 20, clientY: 20 });
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
		'Files',
		'Thread',
		'Browser'
	]);

	fireEvent.pointerDown(screen.getByRole('tab', { name: 'Browser' }), {
		button: 0,
		pointerId: 3,
		clientX: 250,
		clientY: 20
	});
	fireEvent.pointerMove(window, { pointerId: 3, clientX: 750, clientY: 300 });
	expect(container.querySelector('[data-side-panel-drop-preview="right"]')).toBeTruthy();
	fireEvent.pointerUp(window, { pointerId: 3, clientX: 750, clientY: 300 });
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	expect(screen.getAllByRole('tablist').map((list) => list.textContent)).toEqual([
		'FilesThread',
		'Browser'
	]);
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' }));

	const [leftPane, rightPane] = [
		...container.querySelectorAll<HTMLElement>('[data-side-panel-pane]')
	];

	const leftHeader = leftPane!.querySelector<HTMLElement>('[data-side-panel-header]')!;
	const rightHeader = rightPane!.querySelector<HTMLElement>('[data-side-panel-header]')!;
	leftPane!.getBoundingClientRect = () => rect(0, 0, 400, 600);
	leftHeader.getBoundingClientRect = () => rect(0, 0, 400, 40);
	rightPane!.getBoundingClientRect = () => rect(400, 0, 400, 600);
	rightHeader.getBoundingClientRect = () => rect(400, 0, 400, 40);
	assignTabRects(leftHeader, 0);
	assignTabRects(rightHeader, 400);

	fireEvent.pointerDown(screen.getByRole('tab', { name: 'Browser' }), {
		button: 0,
		pointerId: 4,
		clientX: 450,
		clientY: 20
	});
	fireEvent.pointerMove(window, { pointerId: 4, clientX: 110, clientY: 20 });
	fireEvent.pointerUp(window, { pointerId: 4, clientX: 110, clientY: 20 });
	expect(screen.getAllByRole('tablist')).toHaveLength(1);
	expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
		'Files',
		'Browser',
		'Thread'
	]);
	expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' }));
});

it('allows edge-splitting a half-width pane when dragging the only tab from its sibling pane', () => {
	let onResize: (() => void) | null = null;
	const originalResizeObserver = globalThis.ResizeObserver;

	class StubResizeObserver implements ResizeObserver {
		constructor(callback: ResizeObserverCallback) {
			onResize = () => callback([], this);
		}

		observe() {}
		unobserve() {}
		disconnect() {}
	}

	globalThis.ResizeObserver = StubResizeObserver;

	try {
		const { container } = render(<Harness />);
		const root = container.firstElementChild!;
		Object.defineProperty(root, 'clientWidth', { value: 800, configurable: true });
		Object.defineProperty(root, 'clientHeight', { value: 600, configurable: true });
		act(() => onResize?.());

		fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
		fireEvent.click(screen.getByRole('button', { name: 'Browser' }));

		const [leftPane, rightPane] = [
			...container.querySelectorAll<HTMLElement>('[data-side-panel-pane]')
		];

		const leftHeader = leftPane!.querySelector<HTMLElement>('[data-side-panel-header]')!;
		const rightHeader = rightPane!.querySelector<HTMLElement>('[data-side-panel-header]')!;
		leftPane!.getBoundingClientRect = () => rect(0, 0, 400, 600);
		leftHeader.getBoundingClientRect = () => rect(0, 0, 400, 40);
		rightPane!.getBoundingClientRect = () => rect(400, 0, 400, 600);
		rightHeader.getBoundingClientRect = () => rect(400, 0, 400, 40);

		fireEvent.pointerDown(screen.getByRole('tab', { name: 'Browser' }), {
			button: 0,
			pointerId: 1,
			clientX: 450,
			clientY: 20
		});
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 30, clientY: 300 });
		expect(container.querySelector('[data-side-panel-drop-preview="left"]')).toBeTruthy();
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 30, clientY: 300 });

		expect(screen.getAllByRole('tablist').map((list) => list.textContent)).toEqual([
			'Browser',
			'Thread'
		]);
		expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' }));
	} finally {
		globalThis.ResizeObserver = originalResizeObserver;
	}
});
