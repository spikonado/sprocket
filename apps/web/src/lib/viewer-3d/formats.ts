import { isAbsoluteImagePath, isWindowsImagePath } from '$lib/chat/markdown-image-path';
import { decodeImagePath, type MarkdownImageScope } from '$lib/chat/markdown-images';
import { resolveLocalApiBaseUrl } from '$lib/local/client';
import type { WorkspaceFileTarget } from '$lib/types/sprocket';

export type ModelFormat = 'step' | 'iges' | 'brep' | 'stl' | 'obj' | '3mf' | 'glb' | 'gltf' | 'ply';

export const MODEL_FILE = /\.(?:step|stp|iges|igs|brep|brp|stl|obj|3mf|glb|gltf|ply)$/i;

const FORMAT_BY_EXTENSION = new Map<string, ModelFormat>([
	['step', 'step'],
	['stp', 'step'],
	['iges', 'iges'],
	['igs', 'iges'],
	['brep', 'brep'],
	['brp', 'brep'],
	['stl', 'stl'],
	['obj', 'obj'],
	['3mf', '3mf'],
	['glb', 'glb'],
	['gltf', 'gltf'],
	['ply', 'ply']
]);

const FORMAT_LABELS: Record<ModelFormat, string> = {
	step: 'STEP',
	iges: 'IGES',
	brep: 'BREP',
	stl: 'STL',
	obj: 'OBJ',
	'3mf': '3MF',
	glb: 'GLB',
	gltf: 'glTF',
	ply: 'PLY'
};

export function detectModelFormat(
	path: string,
	options?: { stripQuery?: boolean }
): ModelFormat | null {
	const clean = options?.stripQuery ? path.split(/[?#]/, 1)[0] : path;
	const dot = clean.lastIndexOf('.');

	if (dot < 0) return null;

	return FORMAT_BY_EXTENSION.get(clean.slice(dot + 1).toLowerCase()) ?? null;
}

export function modelFormatLabel(format: ModelFormat): string {
	return FORMAT_LABELS[format];
}

/** Builds the local-server URL for a workspace or absolute 3D model path. */
export function markdownModelUrl(source: string, scope?: MarkdownImageScope, version?: string) {
	if (!source) return null;

	if (/^(?:https?:|blob:|\/\/)/i.test(source)) return source;

	if (/^[a-z][a-z\d+.-]*:/i.test(source) && !isWindowsImagePath(source)) return null;

	const path = decodeImagePath(source);

	if (!detectModelFormat(path, { stripQuery: true })) return null;

	const documentPath = scope?.documentPath?.replaceAll('\\', '/');
	const directory = documentPath?.slice(0, documentPath.lastIndexOf('/') + 1) ?? '';
	const resolvedPath = isAbsoluteImagePath(path) ? path : directory + path;

	if (!isAbsoluteImagePath(resolvedPath) && !scope?.workspacePath) return null;

	const query = new URLSearchParams();

	if (scope?.workspacePath) query.set('workspacePath', scope.workspacePath);
	query.set('path', resolvedPath);

	if (version) query.set('v', version);

	const baseUrl = resolveLocalApiBaseUrl();
	const pathUrl = `/api/workspace/model?${query}`;

	return baseUrl && baseUrl !== globalThis.window?.location.origin
		? `${baseUrl}${pathUrl}`
		: pathUrl;
}

export function workspaceModelUrl({ workspacePath, path }: WorkspaceFileTarget, version?: string) {
	return markdownModelUrl(
		path.split('/').map(encodeURIComponent).join('/'),
		{ workspacePath },
		version
	);
}
