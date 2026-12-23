import type { FilesystemBrowseEntry, LocalFolders } from '$lib/types/sprocket';

export const COMPUTER_PATH = '/';
const RESULT_LIMIT = 50;

export type FolderMatch = FilesystemBrowseEntry & { isRepository: boolean };

export function isPathQuery(value: string): boolean {
	return /^([/\\]|~([/\\]|$)|[a-zA-Z]:([/\\]|$))/.test(value);
}

export function isRepositoryQuery(value: string): boolean {
	return /^(https?:\/\/|ssh:\/\/|git@)\S+$|^[\w-]+\/[\w.-]+$/.test(value);
}

function separator(path: string): string {
	return path.includes('\\') || /^[a-zA-Z]:$/.test(path) ? '\\' : '/';
}

export function splitTypedPath(path: string): { directory: string; leaf: string } {
	const end = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
	const leaf = path.slice(end);
	const isNetworkShare = /^\\\\[^\\]+\\[^\\]+$/.test(path);

	return end === 0 || leaf === '.' || leaf === '..' || isNetworkShare
		? { directory: path, leaf: '' }
		: { directory: path.slice(0, end), leaf };
}

export function joinPath(parent: string, ...children: string[]): string {
	return children
		.filter(Boolean)
		.reduce(
			(path, child) =>
				/[/\\]$/.test(path) ? `${path}${child}` : `${path}${separator(path)}${child}`,
			parent
		);
}

export function folderName(path: string): string {
	return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
}

function parentPath(path: string): string {
	return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));
}

function pathInsideHome(path: string, home: string): string | null {
	if (path === home) return '';
	const prefix = /[/\\]$/.test(home) ? home : `${home}${separator(home)}`;

	return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

export function shortPath(path: string, home: string): string {
	const inside = pathInsideHome(path, home);

	return inside === null ? path : `~${separator(path)}${inside}`;
}

export function breadcrumbs(path: string, home: string): { label: string; path: string }[] {
	const crumbs = [{ label: 'Computer', path: COMPUTER_PATH }];
	const inside = pathInsideHome(path, home);
	const root = inside === null ? /^(\\\\[^\\]+\\[^\\]+|[a-zA-Z]:)?[/\\]?/.exec(path)![0] : home;

	if (inside !== null) {
		crumbs.push({ label: 'Home', path: home });
	} else if (/[^/\\]/.test(root)) {
		crumbs.push({ label: root.replace(/[/\\]$/, ''), path: root });
	}

	let current = root;

	for (const name of (inside ?? path.slice(root.length)).split(/[/\\]/).filter(Boolean)) {
		current = joinPath(current || COMPUTER_PATH, name);
		crumbs.push({ label: name, path: current });
	}

	return crumbs;
}

export function searchFolders(folders: LocalFolders, query: string): FolderMatch[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);

	const candidates = [
		...folders.repositories.map((entry) => ({ ...entry, isRepository: true })),
		...folders.folders.map((entry) => ({ ...entry, isRepository: false }))
	];

	return candidates
		.flatMap((entry) => {
			const name = entry.name.toLowerCase();
			const path = shortPath(entry.fullPath, folders.homePath).toLowerCase();

			if (!words.every((word) => path.includes(word))) return [];

			if (name === words.join(' ')) return [{ entry, rank: 0 }];

			if (words.every((word) => name.includes(word)))
				return [{ entry, rank: name.startsWith(words[0] ?? '') ? 1 : 2 }];

			return entry.isRepository || words.some((word) => name.includes(word))
				? [{ entry, rank: 3 }]
				: [];
		})
		.sort((left, right) => left.rank - right.rank)
		.slice(0, RESULT_LIMIT)
		.map(({ entry }) => entry);
}

export function filterEntries(
	entries: FilesystemBrowseEntry[],
	filter: string
): FilesystemBrowseEntry[] {
	const needle = filter.toLowerCase();

	return entries
		.filter(
			({ name }) =>
				name.toLowerCase().includes(needle) && (needle.startsWith('.') || !name.startsWith('.'))
		)
		.sort(
			(left, right) =>
				Number(right.name.toLowerCase().startsWith(needle)) -
				Number(left.name.toLowerCase().startsWith(needle))
		);
}

/** Where most of the user's repositories live, so clones land beside them. */
export function usualProjectsFolder({ repositories, homePath }: LocalFolders): string {
	const counts = new Map<string, number>();

	for (const { fullPath } of repositories) {
		const parent = parentPath(fullPath);
		counts.set(parent, (counts.get(parent) ?? 0) + 1);
	}

	const [usual] = [...counts].sort(([, left], [, right]) => right - left);

	return usual?.[0] || homePath;
}
