import { createContext } from 'react';
import type { WorkspaceFileTarget } from '$lib/types/sprocket';
import { isAbsoluteImagePath, isWindowsImagePath } from './markdown-image-path';
import { decodeImagePath, type MarkdownImageScope } from './markdown-images';
import type { OpenFile } from './side-panel';

export type MarkdownLinkTarget = OpenFile & {
	knownDirectory: boolean;
	fallback?: MarkdownLinkTarget;
};

export type MarkdownFileLinks = {
	roots: readonly string[];
	open: (target: MarkdownLinkTarget) => void;
};

export const MarkdownFileLinksContext = createContext<MarkdownFileLinks | null>(null);

function normalizePath(path: string) {
	const slashed = path.replaceAll('\\', '/');

	const prefix = isWindowsImagePath(slashed)
		? slashed.slice(0, 3)
		: slashed.slice(0, slashed.startsWith('/') ? 1 : 0);

	const parts: string[] = [];

	for (const part of slashed.slice(prefix.length).split('/')) {
		if (!part || part === '.') continue;

		if (part !== '..') parts.push(part);
		else if (parts.pop() === undefined) return null;
	}

	return prefix + parts.join('/');
}

function resolvePath(base: string | null | undefined, path: string) {
	if (isAbsoluteImagePath(path)) return normalizePath(path);

	return base ? normalizePath(`${base}/${path}`) : null;
}

function relativePath(root: string, path: string) {
	const normalizedRoot = normalizePath(root);

	if (!normalizedRoot) return null;

	const windows = isWindowsImagePath(normalizedRoot);
	const comparable = (value: string) => (windows ? value.toLowerCase() : value);

	if (comparable(path) === comparable(normalizedRoot)) return '';

	const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;

	return comparable(path).startsWith(comparable(prefix)) ? path.slice(prefix.length) : null;
}

function joinPath(directory: string, name: string) {
	if (!name) return directory;

	return directory.endsWith('/') ? directory + name : `${directory}/${name}`;
}

export function markdownFileTarget(
	href: string,
	roots: readonly string[],
	scope?: MarkdownImageScope
): MarkdownLinkTarget | null {
	if (href.startsWith('//')) return null;

	if (/^[a-z][a-z\d+.-]*:/i.test(href) && !isWindowsImagePath(href)) return null;

	const path = decodeImagePath(href);

	return path ? fileLinkTarget(path, roots, scope) : null;
}

export function fileLinkTarget(
	path: string,
	roots: readonly string[],
	scope?: MarkdownImageScope
): MarkdownLinkTarget | null {
	const documentPath = scope?.documentPath;
	const [baseRoot] = roots;

	const base = documentPath
		? resolvePath(scope?.workspacePath ?? baseRoot, `${documentPath}/..`)
		: baseRoot;

	const absolute = resolvePath(base, path);

	if (!absolute) return null;

	let target: WorkspaceFileTarget | null = null;

	for (const root of roots) {
		const relative = relativePath(root, absolute);

		if (relative !== null && (!target || relative.length < target.path.length)) {
			target = { workspacePath: root, path: relative };
		}
	}

	const knownDirectory = /[\\/]$/.test(path) || target?.path === '';

	if (target) return { ...target, knownDirectory };

	const split = absolute.lastIndexOf('/') + 1;
	const parent = absolute.slice(0, split - 1);

	return knownDirectory || split === absolute.length
		? { workspacePath: absolute, path: '', knownDirectory: true }
		: {
				workspacePath: /^(?:[a-z]:)?$/i.test(parent) ? absolute.slice(0, split) : parent,
				path: absolute.slice(split),
				knownDirectory: false
			};
}

export async function openMarkdownLink(
	target: MarkdownLinkTarget,
	options: {
		roots: readonly string[];
		entryKind: (entry: WorkspaceFileTarget) => Promise<'file' | 'directory'>;
		openFile: (file: OpenFile) => void;
		openDirectory: (directory: WorkspaceFileTarget) => void;
	}
): Promise<void> {
	const { roots, entryKind, openFile, openDirectory } = options;
	const { workspacePath, path, name, readOnly } = target;
	let directory = target.knownDirectory;

	if (!directory) {
		try {
			directory = (await entryKind({ workspacePath, path })) === 'directory';
		} catch {
			if (target.fallback) return openMarkdownLink({ name, ...target.fallback }, options);
		}
	}

	if (!directory) openFile({ workspacePath, path, name, readOnly });
	else if (roots.includes(workspacePath)) openDirectory({ workspacePath, path });
	else openDirectory({ workspacePath: joinPath(workspacePath, path), path: '' });
}
