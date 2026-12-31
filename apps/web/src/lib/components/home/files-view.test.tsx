import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import FilesView, { type FilesApi } from './files-view';
import type { WorkspaceFileTarget, WorkspaceFilesResult } from '$lib/types/sprocket';

const listing: WorkspaceFilesResult = {
	directories: ['src'],
	files: ['src/main.rs', 'README.md'],
	gitStatus: [{ path: 'src/main.rs', status: 'modified' }],
	scanning: false,
	truncated: false
};

function filesApi(): FilesApi {
	return {
		watchWorkspaceFiles: vi.fn(async (_input, { onEvent, signal }) => {
			onEvent({ kind: 'snapshot', ...listing });
			await new Promise((resolve) => signal.addEventListener('abort', resolve));
		}),
		createWorkspaceFile: vi.fn(async () => {}),
		renameWorkspaceFile: vi.fn(async () => {}),
		deleteWorkspaceFile: vi.fn(async () => {})
	};
}

function renderFiles(
	api: FilesApi,
	onOpenFile = vi.fn(),
	location?: WorkspaceFileTarget,
	onLocationChange = vi.fn()
) {
	render(
		<FilesView
			api={api}
			projectPath="/repo"
			threadCwd="/repo-worktree"
			location={location}
			onLocationChange={onLocationChange}
			active
			onOpenFile={onOpenFile}
			onRenamed={vi.fn()}
			onDeleted={vi.fn()}
		/>
	);
}

function row(path: string) {
	return document
		.querySelector('file-tree-container')
		?.shadowRoot?.querySelector<HTMLElement>(`[role="treeitem"][data-item-path="${path}"]`);
}

it('lists the new root when it switches while a new file is being named', async () => {
	renderFiles(filesApi());
	await waitFor(() => expect(row('README.md')).toBeTruthy());

	fireEvent.click(screen.getByRole('button', { name: 'New file' }));
	fireEvent.click(screen.getByRole('button', { name: 'Project' }));

	await waitFor(() => expect(row('README.md')).toBeTruthy());
	expect(screen.getByRole('button', { name: 'New file' })).toHaveProperty('disabled', false);
});
