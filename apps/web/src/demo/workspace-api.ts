import type { FileEditorApi } from '$lib/components/home/file-editor';
import type { FilesApi } from '$lib/components/home/files-view';
import { kicadSchematicPath } from '$lib/kicad';
import { schematicNets } from '$lib/kicad-viewer/scene';
import type { LocalApi, WorkspaceFilesResult, WorkspaceFileTarget } from '$lib/types/sprocket';

export type WorkspaceFiles = Record<string, () => Promise<string>>;

export type DemoWorkspace = {
	files: WorkspaceFiles;
	/**
	 * Gzipped URLs of each board's precomputed scene and KiCad's GLB of its component models.
	 * They end in `.gzip` because static servers send `.gz` files with `Content-Encoding: gzip`.
	 */
	boards: Record<string, { scene: string; models: string }>;
	/** URLs of each root schematic's precomputed scene, gzipped, and its nets. */
	schematics: Record<string, { scene: string; nets: string }>;
	/** Bundled URLs of 3D model files, which the viewer fetches from the local server's model route. */
	models: Record<string, string>;
	gitStatus: WorkspaceFilesResult['gitStatus'];
};

const READ_ONLY = 'This preview is read-only.';
const VERSION = '1';

const readOnly = async () => {
	throw new Error(READ_ONLY);
};

function untilAborted(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		signal.addEventListener('abort', () => resolve(), { once: true });
	});
}

function parentDirectories(path: string) {
	const parts = path.split('/').slice(0, -1);

	return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

async function gunzip(url: string, signal?: AbortSignal) {
	const response = await fetch(url, { signal });

	if (!response.ok || !response.body) throw new Error('Could not load the KiCad scene.');

	return response.body.pipeThrough(new DecompressionStream('gzip'));
}

/** Answers the local server's `/api/workspace/model` route from the projects' bundled models. */
export function serveWorkspaceModels(workspaces: { path: string; workspace: DemoWorkspace }[]) {
	const fetchOnline = window.fetch.bind(window);

	window.fetch = (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input, window.location.href);

		if (url.pathname !== '/api/workspace/model') return fetchOnline(input, init);

		const model = workspaces.find(({ path }) => path === url.searchParams.get('workspacePath'))
			?.workspace.models[url.searchParams.get('path') ?? ''];

		return model
			? fetchOnline(model, { signal: init?.signal })
			: Promise.resolve(
					Response.json({ error: 'This preview has no such model.' }, { status: 404 })
				);
	};
}

/** A read-only project folder served from memory with the local server's file API shape. */
export function workspaceApi({
	files,
	boards,
	schematics,
	models,
	gitStatus
}: DemoWorkspace): FilesApi & FileEditorApi & Pick<LocalApi, 'workspaceEntryKind'> {
	const paths = [...Object.keys(files), ...Object.keys(models)].sort();
	const directories = [...new Set(paths.flatMap(parentDirectories))].sort();
	const contents = new Map<string, Promise<string>>();

	const read = ({ path }: WorkspaceFileTarget) => {
		// The model viewer only watches a model file for its version.
		const load = path in models ? async () => '' : files[path];

		if (load === undefined) return Promise.reject(new Error(`${path} does not exist.`));

		let content = contents.get(path);

		if (!content) {
			content = load();
			contents.set(path, content);
		}

		return content.then((text) => ({ content: text, version: VERSION }));
	};

	return {
		watchWorkspaceFiles: async (_input, { onEvent, signal }) => {
			onEvent({
				kind: 'snapshot',
				directories,
				files: paths,
				gitStatus,
				scanning: false,
				truncated: false
			});
			await untilAborted(signal);
		},
		watchWorkspaceFile: async (target, { onEvent, signal }) => {
			try {
				const { content, version } = await read(target);
				onEvent({ kind: 'snapshot', content, version, size: content.length, unsupported: null });
			} catch (error) {
				onEvent({ kind: 'error', message: error instanceof Error ? error.message : READ_ONLY });
			}

			await untilAborted(signal);
		},
		workspaceEntryKind: async ({ path }) => {
			if (path in files || path in models) return 'file';

			if (path === '' || directories.includes(path)) return 'directory';

			throw new Error(`${path} does not exist.`);
		},
		writeWorkspaceFile: readOnly,
		createWorkspaceFile: readOnly,
		renameWorkspaceFile: readOnly,
		deleteWorkspaceFile: readOnly,
		kicadScene: async ({ path }, signal) => {
			const board = boards[path];

			if (!board) throw new Error(`${path} has no board scene.`);

			return { scene: await gunzip(board.scene, signal), version: VERSION };
		},
		kicadSchematic: async ({ path }, signal) => {
			const schematic = schematics[kicadSchematicPath(path) ?? ''];

			if (!schematic) throw new Error(`${path} has no schematic scene.`);

			return { scene: await gunzip(schematic.scene, signal), version: VERSION };
		},
		kicadSchematicNets: async ({ path }, signal) => {
			const schematic = schematics[kicadSchematicPath(path) ?? ''];

			if (!schematic) throw new Error(`${path} has no schematic scene.`);

			const response = await fetch(schematic.nets, { signal });

			return { nets: schematicNets.parse(await response.json()), version: VERSION };
		},
		watchKicadSchematic: async ({ path }, { onEvent, signal }) => {
			onEvent(
				schematics[kicadSchematicPath(path) ?? '']
					? { kind: 'snapshot', version: VERSION }
					: { kind: 'error', message: `${path} has no schematic scene.` }
			);
			await untilAborted(signal);
		},
		kicadModels: async ({ path }, signal) => {
			const board = boards[path];

			return board ? gunzip(board.models, signal) : null;
		}
	};
}
