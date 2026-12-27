import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from 'codemirror';
import { Text } from '@codemirror/state';
import { expect, it, vi } from 'vitest';
import type { FileDraft } from '$lib/chat/side-panel';
import type { DiskEvent, WorkspaceFileContent } from '$lib/types/sprocket';
import FileEditor, { type FileEditorApi } from './file-editor';

const file = { workspacePath: '/repo', path: 'notes.txt' };

const saved: WorkspaceFileContent = { content: 'saved', version: 'v1', size: 5, unsupported: null };

function editorView() {
	return EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
}

function pressSave() {
	return act(async () => {
		editorView().contentDOM.dispatchEvent(
			new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })
		);
	});
}

function editorApi(onDisk: WorkspaceFileContent | null) {
	let push: (event: DiskEvent<WorkspaceFileContent>) => void = () => {};

	const api: FileEditorApi = {
		watchWorkspaceFile: vi.fn(async (_input, { onEvent, signal }) => {
			push = (event) => {
				if (!signal.aborted) onEvent(event);
			};

			if (onDisk) onEvent({ kind: 'snapshot', ...onDisk });
			await new Promise((resolve) => signal.addEventListener('abort', resolve));
		}),
		writeWorkspaceFile: vi.fn(),
		kicadModels: vi.fn(),
		kicadScene: vi.fn(),
		kicadSchematic: vi.fn(),
		kicadSchematicNets: vi.fn(),
		watchKicadSchematic: vi.fn()
	};

	return {
		api,
		push: (event: DiskEvent<WorkspaceFileContent>) => act(() => push(event)),
		subscription: () => {
			const current = push;

			return (event: DiskEvent<WorkspaceFileContent>) => act(() => current(event));
		},
		write: (content: WorkspaceFileContent) => {
			onDisk = content;
		}
	};
}

it('reopens with the draft it reported, before the file is read again', async () => {
	let draft: FileDraft | undefined;

	const props = {
		file,
		active: true,
		onSaved: vi.fn(),
		onDraftChange: (next: FileDraft | undefined) => {
			draft = next;
		}
	};

	const first = render(<FileEditor {...props} api={editorApi(saved).api} />);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	editorView().dispatch({ changes: { from: 5, insert: ' and edited' } });
	first.unmount();

	render(<FileEditor {...props} api={editorApi(null).api} initialDraft={draft} />);

	expect(editorView().state.doc.toString()).toBe('saved and edited');
});

it('follows disk changes until there are unsaved edits, then offers a reload', async () => {
	const { api, push } = editorApi(saved);
	render(<FileEditor api={api} file={file} active onDraftChange={vi.fn()} onSaved={vi.fn()} />);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	push({ kind: 'snapshot', ...saved, content: 'outside', version: 'v2' });
	expect(editorView().state.doc.toString()).toBe('outside');

	editorView().dispatch({ changes: { from: 0, insert: 'mine ' } });
	push({ kind: 'snapshot', ...saved, content: 'again', version: 'v3' });
	expect(editorView().state.doc.toString()).toBe('mine outside');

	act(() => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
	expect(editorView().state.doc.toString()).toBe('again');
});

it('ignores snapshots during a save and watches again once it settles', async () => {
	const { api, push, subscription, write } = editorApi(saved);
	let finishWrite: (result: { status: 'saved'; version: string }) => void = () => {};

	vi.mocked(api.writeWorkspaceFile).mockReturnValue(
		new Promise((resolve) => {
			finishWrite = resolve;
		})
	);
	render(<FileEditor api={api} file={file} active onDraftChange={vi.fn()} onSaved={vi.fn()} />);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	editorView().dispatch({ changes: { from: 5, insert: '!' } });
	act(() => {
		editorView().contentDOM.dispatchEvent(
			new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })
		);
	});
	expect(api.writeWorkspaceFile).toHaveBeenCalled();
	const beforeSave = subscription();
	push({ kind: 'snapshot', ...saved, content: 'older', version: 'v0' });
	expect(document.querySelector('[role="alert"]')).toBeNull();

	write({ ...saved, content: 'saved!', version: 'v2' });
	await act(async () => finishWrite({ status: 'saved', version: 'v2' }));
	beforeSave({ kind: 'snapshot', ...saved });

	expect(editorView().state.doc.toString()).toBe('saved!');
	expect(api.watchWorkspaceFile).toHaveBeenCalledTimes(2);
});

it('keeps a failed save error after the file is read again', async () => {
	const { api } = editorApi(saved);
	vi.mocked(api.writeWorkspaceFile).mockRejectedValue(new Error('Disk full'));
	render(<FileEditor api={api} file={file} active onDraftChange={vi.fn()} onSaved={vi.fn()} />);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	editorView().dispatch({ changes: { from: 5, insert: '!' } });
	await pressSave();

	expect(api.watchWorkspaceFile).toHaveBeenCalledTimes(2);
	expect(document.querySelector('[role="alert"]')?.textContent).toBe('Disk full');
});

it('keeps a read-only file unchanged', async () => {
	const { api } = editorApi(saved);
	render(
		<FileEditor
			api={api}
			file={{ ...file, readOnly: true }}
			active
			onDraftChange={vi.fn()}
			onSaved={vi.fn()}
		/>
	);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	expect(editorView().state.readOnly).toBe(true);
	await pressSave();
	expect(api.writeWorkspaceFile).not.toHaveBeenCalled();
});

it('reports a completed save after the editor unmounts', async () => {
	const { api } = editorApi(saved);
	const pending = Promise.withResolvers<Awaited<ReturnType<FileEditorApi['writeWorkspaceFile']>>>();
	vi.mocked(api.writeWorkspaceFile).mockReturnValue(pending.promise);
	const onDraftChange = vi.fn();
	const onSaved = vi.fn();

	const editor = render(
		<FileEditor api={api} file={file} active onDraftChange={onDraftChange} onSaved={onSaved} />
	);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	editorView().dispatch({ changes: { from: 5, insert: '!' } });
	await pressSave();
	editor.unmount();
	await act(async () => pending.resolve({ status: 'saved', version: 'v2' }));
	expect(onSaved.mock.lastCall?.[0].toString()).toBe('saved!');
	expect(onSaved.mock.lastCall?.[1]).toBe('v2');
});

it('rebases a replacement editor on a late save while keeping its newer edits', async () => {
	const { api, push } = editorApi(null);
	const doc = Text.of(['saving']);
	const onDraftChange = vi.fn();

	const props = {
		api,
		file,
		active: true,
		onDraftChange,
		onSaved: vi.fn(),
		initialDraft: { doc, base: Text.of(['saved']), version: 'v1' }
	};

	const editor = render(<FileEditor {...props} />);
	editorView().dispatch({ changes: { from: doc.length, insert: ' and editing' } });
	editor.rerender(<FileEditor {...props} saved={{ doc, version: 'v2' }} />);
	push({ kind: 'snapshot', ...saved, content: 'saving', version: 'v2' });
	expect(editorView().state.doc.toString()).toBe('saving and editing');
	expect(onDraftChange.mock.lastCall?.[0]).toMatchObject({ base: doc, version: 'v2' });
});

it('restores a newer draft without replaying an earlier save', async () => {
	const { api } = editorApi(null);
	const doc = Text.of(['external update and edits']);
	const base = Text.of(['external update']);
	const onDraftChange = vi.fn();

	render(
		<FileEditor
			api={api}
			file={file}
			active
			initialDraft={{ doc, base, version: 'v3' }}
			saved={{ doc: Text.of(['earlier save']), version: 'v2' }}
			onDraftChange={onDraftChange}
			onSaved={vi.fn()}
		/>
	);

	expect(onDraftChange.mock.lastCall?.[0]).toEqual({ doc, base, version: 'v3' });
	await pressSave();
	expect(api.writeWorkspaceFile).toHaveBeenCalledWith({
		...file,
		content: doc.toString(),
		expectedVersion: 'v3'
	});
});

it('offers a reload only once the conflicting disk state is read', async () => {
	const { api, push } = editorApi(saved);
	vi.mocked(api.writeWorkspaceFile)
		.mockRejectedValueOnce(new Error('Disk full'))
		.mockResolvedValueOnce({ status: 'conflict', version: 'v2' });
	render(<FileEditor api={api} file={file} active onDraftChange={vi.fn()} onSaved={vi.fn()} />);

	await waitFor(() => expect(editorView().state.doc.toString()).toBe('saved'));
	editorView().dispatch({ changes: { from: 5, insert: '!' } });
	await pressSave();
	await pressSave();
	expect(document.body.textContent).not.toContain('changed on disk');

	push({ kind: 'snapshot', ...saved, content: 'theirs', version: 'v2' });
	act(() => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
	expect(editorView().state.doc.toString()).toBe('theirs');
	expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('renders markdown files in preview by default and reflects edits when switching tabs', async () => {
	const markdownFile = { workspacePath: '/repo', path: 'docs/README.md' };
	const initial = '# Hello\n\nSee ![board](./board.png).';

	const { api } = editorApi({
		content: initial,
		version: 'v1',
		size: initial.length,
		unsupported: null
	});

	vi.mocked(api.writeWorkspaceFile).mockResolvedValue({ status: 'saved', version: 'v2' });

	const { container } = render(
		<FileEditor api={api} file={markdownFile} active onDraftChange={vi.fn()} onSaved={vi.fn()} />
	);

	const previewTab = screen.getByRole('tab', { name: 'Preview' });
	const editTab = screen.getByRole('tab', { name: 'Edit' });
	expect(previewTab.getAttribute('aria-selected')).toBe('true');

	await waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Hello'));
	expect(container.querySelector('.file-editor')?.hasAttribute('hidden')).toBe(true);
	expect(container.querySelector('img')?.getAttribute('src')).toContain('docs%2F.%2Fboard.png');

	fireEvent.click(editTab);
	expect(editTab.getAttribute('aria-selected')).toBe('true');
	expect(container.querySelector('.file-editor')?.hasAttribute('hidden')).toBe(false);

	editorView().dispatch({ changes: { from: 0, to: 7, insert: '# Updated' } });
	fireEvent.click(previewTab);

	await waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Updated'));

	const previewPanel = screen.getByRole('tabpanel', { name: 'Preview' });
	expect(previewPanel.tabIndex).toBe(0);
	previewPanel.focus();
	expect(document.activeElement).toBe(previewPanel);
	fireEvent.keyDown(previewPanel, { key: 's', ctrlKey: true });

	await waitFor(() =>
		expect(api.writeWorkspaceFile).toHaveBeenCalledWith({
			...markdownFile,
			content: '# Updated\n\nSee ![board](./board.png).',
			expectedVersion: 'v1'
		})
	);
});

it('renders wiring diagrams in preview by default and allows switching to edit', async () => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);

	const wiringFile = { workspacePath: '/repo', path: 'docs/bench.wiring.json' };

	const wiringSource = JSON.stringify({
		title: 'Bench test',
		parts: [
			{ id: 'mcu', name: 'MCU', pins: { right: ['3V3', 'GND'] } },
			{ id: 'sensor', name: 'Sensor', pins: { left: ['VCC', 'GND'] } }
		],
		steps: [
			{
				title: 'Power',
				wires: [
					{ from: 'mcu.3V3', to: 'sensor.VCC', color: 'red' },
					{ from: 'mcu.GND', to: 'sensor.GND', color: 'black' }
				]
			}
		]
	});

	const { api } = editorApi({
		content: wiringSource,
		version: 'v1',
		size: wiringSource.length,
		unsupported: null
	});

	try {
		const { container } = render(
			<FileEditor api={api} file={wiringFile} active onDraftChange={vi.fn()} onSaved={vi.fn()} />
		);

		await waitFor(() => expect(screen.getByText('Bench test')).toBeTruthy());
		expect(container.querySelector('.file-editor')?.hasAttribute('hidden')).toBe(true);

		fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
		expect(container.querySelector('.file-editor')?.hasAttribute('hidden')).toBe(false);
		expect(editorView().state.doc.toString()).toBe(wiringSource);
	} finally {
		vi.unstubAllGlobals();
	}
});
