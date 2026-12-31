import { act, render, waitFor } from '@testing-library/react';
import { EditorView } from 'codemirror';
import { expect, it, vi } from 'vitest';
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
