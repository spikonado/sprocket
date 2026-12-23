import { act, type ComponentProps } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FilesystemBrowseResult } from '$lib/types/sprocket';
import { folderName } from '$lib/workspace/folders';
import ProjectPicker from './project-picker';

type PickerProps = ComponentProps<typeof ProjectPicker>;

function entries(...paths: string[]) {
	return paths.map((fullPath) => ({ name: folderName(fullPath), fullPath }));
}

function directory(parentPath: string, ...children: string[]): FilesystemBrowseResult {
	return { parentPath, missing: '', entries: entries(...children), volumeList: false };
}

const home = directory('/home/me', '/home/me/code', '/home/me/notes');

const directories = new Map(
	Object.entries({
		'~': home,
		'~/': home,
		'/home/me': home,
		'/home/me/code': directory('/home/me/code', '/home/me/code/drone', '/home/me/code/robot'),
		'/home/me/notes': directory('/home/me/notes'),
		'~/new/': { ...home, missing: 'new' }
	})
);

function resolution(workspacePath: string) {
	return {
		workspacePath,
		displayName: folderName(workspacePath),
		repositoryKey: `directory:${workspacePath}`,
		attachmentKey: `directory:${workspacePath}`
	};
}

function renderPicker({
	localApi,
	...overrides
}: Omit<Partial<PickerProps>, 'localApi'> & { localApi?: Partial<PickerProps['localApi']> } = {}) {
	const api = {
		listLocalFolders: vi.fn(async () => ({
			homePath: '/home/me',
			repositories: entries('/home/me/code/drone', '/home/me/code/robot'),
			folders: entries('/home/me/code', '/home/me/notes')
		})),
		browseFilesystem: vi.fn(async ({ path }: { path: string }) => {
			const result = directories.get(path);

			if (!result) throw new Error(`${path} doesn't exist`);

			return result;
		}),
		resolveWorkspacePath: vi.fn(async ({ workspacePath }: { workspacePath: string }) =>
			resolution(workspacePath)
		),
		cloneRepository: vi.fn(async () => resolution('/home/me/code/hello')),
		createGitHubRepository: vi.fn(async () => resolution('/home/me/code/hello')),
		...localApi
	};

	const props: PickerProps = {
		localApi: api,
		userId: 'user-a',
		projects: [],
		onClose: vi.fn(),
		onSelect: vi.fn(async () => {}),
		...overrides
	};

	render(<ProjectPicker {...props} />);

	return { api, props, user: userEvent.setup() };
}

function options() {
	return screen.queryAllByRole('option').map((option) => option.children[1]?.textContent);
}

async function expectAdded(props: PickerProps, workspacePath: string) {
	await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
	expect(props.onSelect).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ workspacePath })
	);
}

describe('ProjectPicker', () => {
	it('lists repositories that are not added yet and adds one with a click', async () => {
		const { props, user } = renderPicker({ projects: [{ workspacePath: '/home/me/code/drone' }] });

		await user.click(await screen.findByRole('option', { name: /robot/ }));

		expect(props.onSelect).toHaveBeenCalledOnce();
		await expectAdded(props, '/home/me/code/robot');
	});

	it('finds any folder by name and adds it with Enter', async () => {
		const { props, user } = renderPicker();
		await screen.findByRole('option', { name: /robot/ });

		await user.keyboard('notes');
		expect(options()).toEqual(['notes']);
		await user.keyboard('{Enter}');

		await expectAdded(props, '/home/me/notes');
	});

	it('looks inside folders with Enter, then adds the open folder', async () => {
		const { props, user } = renderPicker();

		await user.click(screen.getByRole('button', { name: 'Browse' }));
		await screen.findByRole('button', { name: 'Add “Home”' });
		await user.keyboard('{ArrowDown}{Enter}');
		await screen.findByRole('button', { name: 'Add “notes”' });
		expect(props.onSelect).not.toHaveBeenCalled();
		await user.keyboard('{Enter}');

		await expectAdded(props, '/home/me/notes');
	});

	it('goes up with Backspace and with the folder path', async () => {
		const { user } = renderPicker();

		await user.click(screen.getByRole('button', { name: 'Browse' }));
		await user.click(await screen.findByRole('option', { name: /code/ }));
		await waitFor(() => expect(options()).toEqual(['drone', 'robot']));
		await user.keyboard('{Backspace}');
		await waitFor(() => expect(options()).toEqual(['code', 'notes']));

		await user.click(screen.getByRole('option', { name: /code/ }));
		await waitFor(() => expect(options()).toEqual(['drone', 'robot']));
		await user.click(screen.getByRole('button', { name: 'Home' }));
		await waitFor(() => expect(options()).toEqual(['code', 'notes']));
	});

	it('adds a pasted path with Enter', async () => {
		const { props, user } = renderPicker();

		await user.paste('~/code');
		await screen.findByRole('button', { name: 'Add “code”' });
		await user.keyboard('{Enter}');

		await expectAdded(props, '/home/me/code');
	});

	it.each([
		['~/robots', '/home/me/robots'],
		['~/new/robots', '/home/me/new/robots']
	])('creates the missing folder %s', async (typed, workspacePath) => {
		const { api, props, user } = renderPicker();

		await user.paste(typed);
		await user.click(await screen.findByRole('button', { name: 'Create “robots” and add' }));

		await expectAdded(props, workspacePath);
		expect(api.resolveWorkspacePath).toHaveBeenCalledWith({ workspacePath, createIfMissing: true });
	});

	it('cannot add a folder that failed to open', async () => {
		const { props, user } = renderPicker();

		await user.paste('/gone/');
		expect((await screen.findByRole('alert')).textContent).toBe("/gone/ doesn't exist");
		await user.keyboard('{Enter}');

		expect(props.onSelect).not.toHaveBeenCalled();
	});

	it('lists Windows drives without offering to add them', async () => {
		const { user } = renderPicker({
			localApi: {
				browseFilesystem: async ({ path }) =>
					path === '/'
						? {
								parentPath: '\\',
								missing: '',
								entries: [
									{ name: 'C:\\', fullPath: 'C:\\' },
									{ name: 'D:\\', fullPath: 'D:\\' }
								],
								volumeList: true
							}
						: directory(path, 'D:\\robot')
			}
		});

		await user.paste('/');
		await waitFor(() => expect(options()).toEqual(['C:\\', 'D:\\']));
		expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();

		await user.click(screen.getByRole('option', { name: /D:/ }));
		await waitFor(() => expect(options()).toEqual(['robot']));
		expect(screen.getByRole('button', { name: 'Add “D:”' })).toBeTruthy();
	});

	it('keeps the picker open to retry after an error', async () => {
		const onSelect = vi
			.fn<PickerProps['onSelect']>()
			.mockRejectedValueOnce(new Error('Repository is already attached to /srv/robot'))
			.mockResolvedValue(undefined);

		const { props, user } = renderPicker({ onSelect });
		const robot = await screen.findByRole('option', { name: /robot/ });

		await user.click(robot);
		expect((await screen.findByRole('alert')).textContent).toContain('already attached');
		expect(props.onClose).not.toHaveBeenCalled();

		await user.click(robot);
		await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
	});

	it('looks for a moved project by name when reconnecting', async () => {
		const { props, user } = renderPicker({ reconnecting: 'octo/robot' });

		await waitFor(() => expect(options()).toEqual(['robot']));
		await user.keyboard('{Enter}');

		await expectAdded(props, '/home/me/code/robot');
	});

	it('clones a pasted repository beside the other repositories', async () => {
		const { api, props, user } = renderPicker();
		await screen.findByRole('option', { name: /robot/ });

		await user.paste('https://github.com/octo/hello');
		await user.keyboard('{Enter}');
		await screen.findByRole('button', { name: 'Clone into “code”' });
		await waitFor(() => expect(options()).toEqual(['drone', 'robot']));
		await user.keyboard('{Enter}');

		await expectAdded(props, '/home/me/code/hello');
		expect(api.cloneRepository).toHaveBeenCalledWith({
			userId: 'user-a',
			source: 'https://github.com/octo/hello',
			parentPath: '/home/me/code'
		});
	});

	it('drops a clone that finishes after going back', async () => {
		let finishClone = () => {};

		const cloneRepository = vi.fn(
			() =>
				new Promise<ReturnType<typeof resolution>>((resolve) => {
					finishClone = () => resolve(resolution('/home/me/code/hello'));
				})
		);

		const { props, user } = renderPicker({ localApi: { cloneRepository } });
		await screen.findByRole('option', { name: /robot/ });

		await user.paste('octo/hello');
		await user.keyboard('{Enter}');
		await waitFor(() => expect(options()).toEqual(['drone', 'robot']));
		await user.keyboard('{Enter}');
		await waitFor(() => expect(cloneRepository).toHaveBeenCalled());
		await user.click(screen.getByRole('button', { name: 'Back' }));
		await act(async () => finishClone());

		expect(props.onSelect).not.toHaveBeenCalled();
	});

	it('creates a public GitHub repository from its name', async () => {
		const { api, user } = renderPicker();
		await screen.findByRole('option', { name: /robot/ });

		await user.click(screen.getByRole('button', { name: 'New GitHub repo' }));
		await user.keyboard('hello');
		await user.click(screen.getByRole('radio', { name: /^Public/ }));
		await user.click(screen.getByRole('button', { name: 'Choose folder' }));
		await waitFor(() => expect(options()).toEqual(['drone', 'robot']));
		await user.click(screen.getByRole('button', { name: 'Create in “code”' }));

		await waitFor(() =>
			expect(api.createGitHubRepository).toHaveBeenCalledWith({
				userId: 'user-a',
				name: 'hello',
				visibility: 'public',
				parentPath: '/home/me/code'
			})
		);
	});
});
