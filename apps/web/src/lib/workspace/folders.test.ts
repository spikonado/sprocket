import { describe, expect, it } from 'vitest';
import {
	breadcrumbs,
	filterEntries,
	isPathQuery,
	isRepositoryQuery,
	joinPath,
	searchFolders,
	shortPath,
	splitTypedPath,
	usualProjectsFolder
} from './folders';

function entry(fullPath: string) {
	return { name: fullPath.split(/[/\\]/).at(-1)!, fullPath };
}

const folders = {
	homePath: '/home/me',
	repositories: [
		'/home/me/code/drone',
		'/home/me/code/my-robot-arm',
		'/home/me/robot',
		'/home/me/robot-lab/firmware'
	].map(entry),
	folders: ['/home/me/robot-lab', '/home/me/robot-lab/photos'].map(entry)
};

describe('folders', () => {
	it.each(['~', '~/code', '/srv', '\\', '\\\\server\\share', 'C:', 'D:\\code', 'E:/code'])(
		'treats %s as a path',
		(query) => expect(isPathQuery(query)).toBe(true)
	);

	it.each(['robot', 'octo/robot', 'https://github.com/octo/robot'])(
		'treats %s as a search',
		(query) => expect(isPathQuery(query)).toBe(false)
	);

	it.each(['octo/robot', 'https://github.com/octo/robot.git', 'git@github.com:octo/robot.git'])(
		'offers to clone %s',
		(query) => expect(isRepositoryQuery(query)).toBe(true)
	);

	it.each([
		['~/code/ro', '~/code/', 'ro'],
		['~', '~', ''],
		['~/code/..', '~/code/..', ''],
		['D:', 'D:', ''],
		['D:\\code\\ro', 'D:\\code\\', 'ro'],
		['\\\\server\\share', '\\\\server\\share', '']
	])('splits the typed path %s', (path, directory, leaf) => {
		expect(splitTypedPath(path)).toEqual({ directory, leaf });
	});

	it('joins and shortens paths with their own separator', () => {
		expect(joinPath('/', 'srv', '', 'robot')).toBe('/srv/robot');
		expect(joinPath('D:\\', 'code')).toBe('D:\\code');
		expect(shortPath('/home/me/robot', '/home/me')).toBe('~/robot');
		expect(shortPath('/home/melissa/robot', '/home/me')).toBe('/home/melissa/robot');
		expect(shortPath('C:\\Users\\me\\robot', 'C:\\Users\\me')).toBe('~\\robot');
	});

	it.each([
		['/', '/home/me', [['Computer', '/']]],
		[
			'/home/me/code',
			'/home/me',
			[
				['Computer', '/'],
				['Home', '/home/me'],
				['code', '/home/me/code']
			]
		],
		[
			'/srv/robot',
			'/home/me',
			[
				['Computer', '/'],
				['srv', '/srv'],
				['robot', '/srv/robot']
			]
		],
		[
			'D:\\code',
			'C:\\Users\\me',
			[
				['Computer', '/'],
				['D:', 'D:\\'],
				['code', 'D:\\code']
			]
		],
		[
			'\\\\server\\share\\code',
			'C:\\Users\\me',
			[
				['Computer', '/'],
				['\\\\server\\share', '\\\\server\\share\\'],
				['code', '\\\\server\\share\\code']
			]
		]
	])('breaks %s into parents', (path, home, expected) => {
		expect(breadcrumbs(path, home).map((crumb) => [crumb.label, crumb.path])).toEqual(expected);
	});

	it('ranks name matches above path matches and leaves out unrelated subfolders', () => {
		expect(searchFolders(folders, 'robot').map(({ name }) => name)).toEqual([
			'robot',
			'robot-lab',
			'my-robot-arm',
			'firmware'
		]);
		expect(searchFolders(folders, 'arm robot').map(({ name }) => name)).toEqual(['my-robot-arm']);
	});

	it('shows hidden folders only when asked for', () => {
		const entries = ['/a/.config', '/a/my-code', '/a/code'].map(entry);
		expect(filterEntries(entries, 'CO').map(({ name }) => name)).toEqual(['code', 'my-code']);
		expect(filterEntries(entries, '.c').map(({ name }) => name)).toEqual(['.config']);
	});

	it('suggests the folder that holds the most repositories', () => {
		expect(usualProjectsFolder(folders)).toBe('/home/me/code');
		expect(usualProjectsFolder({ ...folders, repositories: [] })).toBe('/home/me');
	});
});
