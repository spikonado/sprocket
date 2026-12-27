import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { basicSetup, EditorView } from 'codemirror';
import { Activity, useEffect, useId, useRef, useState } from 'react';
import ChatMarkdown from '$lib/components/chat-markdown';
import CsvTable from '$lib/components/home/csv-table';
import KicadViewer, { type KicadViewerApi } from '$lib/components/home/kicad-viewer';
import ModelViewer from '$lib/components/home/model-viewer';
import LazyWiringView from '$lib/components/lazy-wiring-view';
import MediaPlayer from '$lib/components/media-player';
import { PdfFile } from '$lib/components/pdf-viewer';
import { workspaceFileUrl } from '$lib/chat/markdown-images';
import { leafName, type FileDraft, type FileSave, type OpenFile } from '$lib/chat/side-panel';
import { useFileVersion, type FileVersionApi } from '$lib/home/use-file-version';
import { usePageVisible } from '$lib/page-visibility';
import { KICAD_FILE } from '$lib/kicad';
import { detectMediaKind, type MediaKind } from '$lib/media/formats';
import { MODEL_FILE } from '$lib/viewer-3d/formats';
import type { LocalApi, WorkspaceFileContent, WorkspaceFileTarget } from '$lib/types/sprocket';

export type FileEditorApi = Pick<LocalApi, 'writeWorkspaceFile'> & KicadViewerApi;

type Props = {
	api: FileEditorApi | null;
	file: OpenFile;
	initialDraft?: FileDraft;
	saved?: FileSave;
	active: boolean;
	onDraftChange: (draft: FileDraft | undefined) => void;
	onSaved: (doc: Text, version: string) => void;
};

type Status =
	| { kind: 'loading' }
	| { kind: 'text' }
	| { kind: 'unsupported'; message: string }
	| { kind: 'error'; message: string };

type PreviewKind = 'markdown' | 'wiring' | 'csv' | 'tsv';

type FileViewMode = 'preview' | 'edit';

const RECONNECT_MS = 1_000;

const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;

const MARKDOWN_EXTENSIONS = /\.(?:md|markdown)$/i;

const WIRING_EXTENSIONS = /\.wiring\.json$/i;

const CSV_EXTENSIONS = /\.csv$/i;

const TSV_EXTENSIONS = /\.(?:tsv|tab)$/i;

const FILE_VIEW_TABS = [
	{ id: 'preview', label: 'Preview' },
	{ id: 'edit', label: 'Edit' }
] as const satisfies readonly { id: FileViewMode; label: string }[];

function filePreviewKind(path: string): PreviewKind | null {
	if (WIRING_EXTENSIONS.test(path)) return 'wiring';

	if (MARKDOWN_EXTENSIONS.test(path)) return 'markdown';

	if (CSV_EXTENSIONS.test(path)) return 'csv';

	if (TSV_EXTENSIONS.test(path)) return 'tsv';

	return null;
}

const editorTheme = EditorView.theme({
	'&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--background)' },
	'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
	'.cm-content': { caretColor: 'var(--foreground)' },
	'.cm-gutters': {
		backgroundColor: 'var(--background)',
		color: 'var(--muted-foreground)',
		border: 'none'
	},
	'.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover-fill)' },
	'&.cm-focused': { outline: 'none' },
	'&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
		backgroundColor: 'var(--selection)'
	},
	'.cm-cursor': { borderLeftColor: 'var(--foreground)' },
	'.cm-panels': { backgroundColor: 'var(--muted)', color: 'var(--foreground)' },
	'.cm-tooltip': {
		backgroundColor: 'var(--surface)',
		border: '1px solid var(--hairline)',
		borderRadius: '6px'
	}
});

export default function FileEditor(props: Props) {
	if (IMAGE_EXTENSIONS.test(props.file.path)) {
		return (
			<ImagePreview key={`${props.file.workspacePath}\n${props.file.path}`} file={props.file} />
		);
	}

	const mediaKind = detectMediaKind(props.file.path);

	if (mediaKind) {
		return (
			<MediaPreview api={props.api} file={props.file} active={props.active} kind={mediaKind} />
		);
	}

	if (MODEL_FILE.test(props.file.path)) {
		return (
			<ModelViewer
				key={`${props.file.workspacePath}\n${props.file.path}`}
				api={props.api}
				file={props.file}
				active={props.active}
			/>
		);
	}

	if (KICAD_FILE.test(props.file.path)) {
		return (
			<KicadViewer
				key={`${props.file.workspacePath}\n${props.file.path}`}
				api={props.api}
				file={props.file}
				active={props.active}
			/>
		);
	}

	return <TextFileEditor key={props.file.readOnly ? 'read-only' : 'editable'} {...props} />;
}

function ImagePreview({ file }: { file: WorkspaceFileTarget }) {
	const src = workspaceFileUrl('image', file);
	const [failed, setFailed] = useState(false);

	if (failed) {
		return (
			<p role="alert" className="text-muted-foreground p-3 text-sm">
				Could not load this image. It may have been moved or deleted.
			</p>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
			{src ? (
				<img
					src={src}
					alt={leafName(file.path)}
					className="max-h-full max-w-full"
					onError={() => setFailed(true)}
				/>
			) : null}
		</div>
	);
}

function MediaPreview({
	api,
	file,
	active,
	kind
}: {
	api: FileVersionApi | null;
	file: WorkspaceFileTarget;
	active: boolean;
	kind: MediaKind;
}) {
	const version = useFileVersion(api, file, active);
	const src = workspaceFileUrl('media', file, version ?? undefined);

	if (!src) return null;

	const name = leafName(file.path);

	if (kind === 'pdf') return <PdfFile src={src} name={name} />;

	return (
		<Activity mode={active ? 'visible' : 'hidden'}>
			<MediaPlayer src={src} kind={kind} name={name} fill />
		</Activity>
	);
}

function TextFileEditor({ api, file, initialDraft, saved, active, onDraftChange, onSaved }: Props) {
	const previewKind = filePreviewKind(file.path);
	const [status, setStatus] = useState<Status>({ kind: 'loading' });
	const [viewMode, setViewMode] = useState<FileViewMode>('preview');
	const [previewContent, setPreviewContent] = useState('');
	const [readError, setReadError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [diskChange, setDiskChange] = useState<WorkspaceFileContent | null>(null);
	const viewId = useId();
	const containerRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const savedDoc = useRef<Text | null>(null);
	const version = useRef<string | null>(null);
	const savesInFlight = useRef(0);
	const rewatch = useRef(() => {});
	const visible = usePageVisible();
	const language = useRef(new Compartment());
	const latest = useRef({ api, file, onDraftChange, onSaved });
	latest.current = { api, file, onDraftChange, onSaved };
	const showPreview = previewKind !== null && viewMode === 'preview';

	const actions = useRef<{
		save: (overwrite: boolean) => void;
		absorb: (result: WorkspaceFileContent, force: boolean) => void;
		readFailed: (message: string) => void;
		replace: typeof replaceContent;
	}>({ save: () => {}, absorb: () => {}, readFailed: () => {}, replace: () => {} });

	function reportDraft() {
		const view = viewRef.current;
		const base = savedDoc.current;

		if (!view || !base || version.current === null) return;
		latest.current.onDraftChange(
			view.state.doc.eq(base) ? undefined : { doc: view.state.doc, base, version: version.current }
		);
	}

	function extensions(): Extension[] {
		return [
			basicSetup,
			editorTheme,
			syntaxHighlighting(classHighlighter),
			language.current.of([]),
			EditorState.readOnly.of(latest.current.file.readOnly ?? false),
			keymap.of([
				{
					key: 'Mod-s',
					preventDefault: true,
					run: () => {
						actions.current.save(false);

						return true;
					}
				}
			]),
			EditorView.updateListener.of((update) => {
				if (update.docChanged) reportDraft();
			})
		];
	}

	function replaceContent(content: string | Text, nextVersion: string, base?: Text) {
		const view = viewRef.current;

		if (!view) return;
		const selection = view.state.selection.main.head;
		view.setState(
			EditorState.create({
				doc: content,
				selection: { anchor: Math.min(selection, content.length) },
				extensions: extensions()
			})
		);
		void loadLanguage(view);
		savedDoc.current = base ?? view.state.doc;
		version.current = nextVersion;

		if (filePreviewKind(latest.current.file.path) !== null) {
			setPreviewContent(view.state.doc.toString());
		}

		setDiskChange(null);
		setSaveError(null);
		reportDraft();
	}

	function selectView(next: FileViewMode) {
		if (next === 'preview' && viewRef.current) {
			setPreviewContent(viewRef.current.state.doc.toString());
		}

		setViewMode(next);
	}

	async function loadLanguage(view: EditorView) {
		const description = LanguageDescription.matchFilename(
			languages,
			leafName(latest.current.file.path)
		);

		const support = description ? await description.load().catch(() => null) : null;

		if (support && viewRef.current === view) {
			view.dispatch({ effects: language.current.reconfigure(support) });
		}
	}

	function readFailed(message: string) {
		if (version.current === null) setStatus({ kind: 'error', message });
		else setReadError(message);
	}

	function absorb(result: WorkspaceFileContent, force: boolean) {
		const view = viewRef.current;
		const hasEdits = !!view && !!savedDoc.current && !view.state.doc.eq(savedDoc.current);

		if (result.unsupported) {
			if (hasEdits && !force) {
				setDiskChange(result);

				return;
			}

			setStatus({
				kind: 'unsupported',
				message:
					result.unsupported === 'binary'
						? 'This file is binary and can’t be shown as text.'
						: `This file is too large to edit here (${(result.size / 1024 / 1024).toFixed(1)} MB).`
			});

			return;
		}

		setStatus({ kind: 'text' });
		setReadError(null);

		if (result.version === version.current) {
			setDiskChange(null);

			return;
		}

		if (hasEdits && !force) setDiskChange(result);
		else replaceContent(result.content ?? '', result.version);
	}

	async function save(overwrite: boolean) {
		const { api, file, onSaved } = latest.current;
		const view = viewRef.current;

		if (!api || !view || version.current === null || file.readOnly) return;

		const doc = view.state.doc;
		savesInFlight.current++;

		try {
			const result = await api.writeWorkspaceFile({
				...file,
				content: doc.toString(),
				expectedVersion: overwrite ? null : version.current
			});

			if (result.status === 'conflict') return;

			savedDoc.current = doc;
			version.current = result.version;
			setDiskChange(null);
			setSaveError(null);

			if (viewRef.current === view) reportDraft();
			onSaved(doc, result.version);
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : 'Could not save the file.');
		} finally {
			savesInFlight.current--;
			rewatch.current();
		}
	}

	actions.current = {
		save: (overwrite) => void save(overwrite),
		absorb,
		readFailed,
		replace: replaceContent
	};

	const initialDraftRef = useRef(
		initialDraft ?? (saved ? { ...saved, base: saved.doc } : undefined)
	);

	const appliedSave = useRef(saved);

	useEffect(() => {
		if (!containerRef.current) return;

		const view = new EditorView({ parent: containerRef.current });

		viewRef.current = view;

		if (initialDraftRef.current) {
			const { doc, version, base } = initialDraftRef.current;

			actions.current.replace(doc, version, base);
			setStatus({ kind: 'text' });
		}

		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, []);

	useEffect(() => {
		if (saved === appliedSave.current) return;
		appliedSave.current = saved;

		if (!saved || version.current === saved.version) return;
		savedDoc.current = saved.doc;
		version.current = saved.version;
		setDiskChange(null);
		reportDraft();
	}, [saved]);

	useEffect(() => {
		if (!viewRef.current) return;
		void loadLanguage(viewRef.current);

		if (previewKind !== null) {
			setPreviewContent(viewRef.current.state.doc.toString());
		}
	}, [file.workspacePath, file.path, previewKind]);

	useEffect(() => {
		if (!api || !active || !visible) return;
		const target = { workspacePath: file.workspacePath, path: file.path };
		let controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;

		async function watch() {
			const current = new AbortController();
			controller = current;

			try {
				await api!.watchWorkspaceFile(target, {
					signal: current.signal,
					onEvent: (event) => {
						if (savesInFlight.current > 0) return;

						if (event.kind === 'error') return actions.current.readFailed(event.message);
						actions.current.absorb(event, false);
					}
				});
			} catch (error) {
				if (!current.signal.aborted) {
					actions.current.readFailed(
						error instanceof Error ? error.message : 'Could not read the file.'
					);
				}
			}

			if (!current.signal.aborted) timer = setTimeout(watch, RECONNECT_MS);
		}

		rewatch.current = () => {
			if (savesInFlight.current > 0) return;
			controller.abort();
			clearTimeout(timer);
			void watch();
		};

		void watch();

		return () => {
			rewatch.current = () => {};

			controller.abort();
			clearTimeout(timer);
		};
	}, [api, active, visible, file.workspacePath, file.path]);

	return (
		<div
			className="flex min-h-0 flex-1 flex-col"
			onKeyDown={(event) => {
				if (showPreview && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
					event.preventDefault();
					actions.current.save(false);
				}
			}}
		>
			{previewKind !== null ? (
				<div className="border-hairline flex shrink-0 items-center border-b px-2 py-1.5">
					<div
						role="tablist"
						aria-label="File view"
						aria-orientation="horizontal"
						className="bg-muted flex shrink-0 rounded-full p-0.5 text-xs"
						onKeyDown={(event) => {
							const next =
								event.key === 'ArrowLeft' || event.key === 'ArrowRight'
									? viewMode === 'preview'
										? 1
										: 0
									: event.key === 'Home'
										? 0
										: event.key === 'End'
											? FILE_VIEW_TABS.length - 1
											: null;

							if (next === null) return;
							event.preventDefault();
							selectView(FILE_VIEW_TABS[next].id);
							const button = event.currentTarget.children[next];

							if (button instanceof HTMLElement) button.focus();
						}}
					>
						{FILE_VIEW_TABS.map((item) => {
							const selected = viewMode === item.id;

							return (
								<button
									key={item.id}
									id={`${viewId}-tab-${item.id}`}
									type="button"
									role="tab"
									aria-selected={selected}
									aria-controls={`${viewId}-panel-${item.id}`}
									tabIndex={selected ? 0 : -1}
									onClick={() => selectView(item.id)}
									className={`focus-visible:ring-ring rounded-full px-2.5 py-0.5 transition focus-visible:ring-2 focus-visible:outline-none ${
										selected
											? 'bg-background text-foreground shadow-sm'
											: 'text-muted-foreground hover:text-foreground'
									}`}
								>
									{item.id === 'edit' && file.readOnly ? 'Source' : item.label}
								</button>
							);
						})}
					</div>
				</div>
			) : null}
			{diskChange ? (
				<div
					role="alert"
					className="border-hairline flex shrink-0 items-center gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-900 dark:text-amber-100"
				>
					<span className="min-w-0 flex-1">This file changed on disk while you were editing.</span>
					<button
						type="button"
						onClick={() => actions.current.absorb(diskChange, true)}
						className="hover:bg-hover-fill shrink-0 rounded px-2 py-0.5"
					>
						Reload
					</button>
					<button
						type="button"
						onClick={() => actions.current.save(true)}
						className="hover:bg-hover-fill shrink-0 rounded px-2 py-0.5"
					>
						Overwrite
					</button>
				</div>
			) : null}
			{saveError || readError ? (
				<p
					role="alert"
					className="border-hairline text-destructive shrink-0 border-b px-3 py-1.5 text-xs"
				>
					{saveError ?? readError}
				</p>
			) : null}
			{status.kind !== 'text' ? (
				<p
					role={status.kind === 'error' ? 'alert' : 'status'}
					className="text-muted-foreground p-3 text-sm"
				>
					{status.kind === 'loading' ? 'Loading…' : status.message}
				</p>
			) : null}
			{status.kind === 'text' && showPreview ? (
				<div
					id={`${viewId}-panel-preview`}
					role="tabpanel"
					aria-labelledby={`${viewId}-tab-preview`}
					tabIndex={0}
					className={`focus-visible:ring-ring min-h-0 flex-1 overflow-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset ${previewKind === 'wiring' ? 'px-4' : 'p-4'}`}
				>
					{previewKind === 'wiring' ? (
						<LazyWiringView
							source={previewContent}
							fallback={
								<pre className="h-full overflow-auto py-3 text-[13px] leading-6">
									<code>{previewContent}</code>
								</pre>
							}
						/>
					) : previewKind === 'csv' || previewKind === 'tsv' ? (
						<CsvTable source={previewContent} delimiter={previewKind === 'csv' ? ',' : '\t'} />
					) : (
						<Activity mode={active ? 'visible' : 'hidden'}>
							<ChatMarkdown
								content={previewContent}
								className="text-foreground text-sm"
								openLinksInNewTab
								imageScope={{
									workspacePath: file.workspacePath,
									documentPath: file.path
								}}
							/>
						</Activity>
					)}
				</div>
			) : null}
			<div
				ref={containerRef}
				id={previewKind !== null ? `${viewId}-panel-edit` : undefined}
				role={previewKind !== null ? 'tabpanel' : undefined}
				aria-labelledby={previewKind !== null ? `${viewId}-tab-edit` : undefined}
				hidden={status.kind !== 'text' || showPreview}
				className="file-editor min-h-0 flex-1 overflow-hidden"
			/>
		</div>
	);
}
