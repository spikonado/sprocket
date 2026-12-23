import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
	ChevronRight,
	CornerDownLeft,
	Folder,
	FolderGit2,
	FolderOpen,
	GitBranchPlus,
	HardDrive,
	LoaderCircle,
	Plus,
	Search,
	type LucideIcon
} from 'lucide-react';
import MobileSelectorSheet from '$lib/components/ui/mobile-selector-sheet';
import type {
	FilesystemBrowseResult,
	LocalApi,
	LocalFolders,
	Project,
	RepositoryVisibility,
	WorkspacePathResolution
} from '$lib/types/sprocket';
import {
	COMPUTER_PATH,
	breadcrumbs,
	filterEntries,
	folderName,
	isPathQuery,
	isRepositoryQuery,
	joinPath,
	searchFolders,
	shortPath,
	splitTypedPath,
	usualProjectsFolder
} from '$lib/workspace/folders';
import { BackButton, RepositoryForm, type RepositorySource } from './project-picker-steps';

type ProjectPickerLocalApi = Pick<
	LocalApi,
	| 'browseFilesystem'
	| 'listLocalFolders'
	| 'resolveWorkspacePath'
	| 'cloneRepository'
	| 'createGitHubRepository'
>;

export type ProjectSelection = Pick<
	WorkspacePathResolution,
	'workspacePath' | 'displayName' | 'repositoryKey'
>;

type Loaded<T> =
	{ status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed'; message: string };

type Step = { kind: 'find' } | { kind: 'name' | 'destination'; source: RepositorySource };

type Row = {
	key: string;
	Icon: LucideIcon;
	name: string;
	detail?: string;
	tag?: string;
	action: string;
	run: () => void;
};

const loading = { status: 'loading' } as const;

function failure(message: string) {
	return { status: 'failed' as const, message };
}

function RowList({
	rows,
	activeIndex,
	onActivate
}: {
	rows: Row[];
	activeIndex: number;
	onActivate: (index: number) => void;
}) {
	return (
		<div id="project-picker-folders" role="listbox" aria-label="Folders" className="pb-2">
			{rows.map(({ key, Icon, name, detail, tag, action, run }, index) => {
				const active = index === activeIndex;

				return (
					<button
						key={key}
						id={`project-picker-folder-${index}`}
						type="button"
						role="option"
						aria-selected={active}
						tabIndex={-1}
						className={`flex min-h-11 w-full cursor-pointer scroll-mt-32 items-center gap-3 rounded-xl px-3 py-2 text-left text-sm outline-none ${
							active ? 'bg-hover-fill-strong' : ''
						}`}
						onClick={run}
						onPointerMove={() => onActivate(index)}
					>
						<Icon className="text-muted-foreground size-4.5 shrink-0" aria-hidden="true" />
						<span className="text-foreground max-w-[60%] shrink-0 truncate">{name}</span>
						<span className="text-muted-foreground min-w-0 flex-1 truncate text-[13px]">
							{detail}
						</span>
						{active ? (
							<span className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-[13px]">
								{action}
								<CornerDownLeft className="size-3.5" aria-hidden="true" />
							</span>
						) : (
							tag && <span className="text-muted-foreground shrink-0 text-[13px]">{tag}</span>
						)}
					</button>
				);
			})}
		</div>
	);
}

function SourceButton({
	Icon,
	onClick,
	children
}: {
	Icon: LucideIcon;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			className="border-border text-foreground hover:bg-hover-fill focus-visible:ring-ring flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-[13px] outline-none focus-visible:ring-2"
			onClick={onClick}
		>
			<Icon className="text-muted-foreground size-4" aria-hidden="true" />
			{children}
		</button>
	);
}

function useLocalFolders(localApi: ProjectPickerLocalApi): Loaded<LocalFolders> {
	const [folders, setFolders] = useState<Loaded<LocalFolders>>(loading);

	useEffect(() => {
		let current = true;

		localApi.listLocalFolders().then(
			(value) => current && setFolders({ status: 'ready', value }),
			(error) =>
				current &&
				setFolders(failure(error instanceof Error ? error.message : 'Could not look for projects.'))
		);

		return () => {
			current = false;
		};
	}, [localApi]);

	return folders;
}

function useDirectory(
	localApi: ProjectPickerLocalApi,
	path: string | null
): Loaded<FilesystemBrowseResult> {
	const [listing, setListing] = useState<{
		path: string;
		result: Loaded<FilesystemBrowseResult>;
	} | null>(null);

	useEffect(() => {
		if (path === null) return;
		let current = true;

		localApi.browseFilesystem({ path }).then(
			(value) => current && setListing({ path, result: { status: 'ready', value } }),
			(error) =>
				current &&
				setListing({
					path,
					result: failure(error instanceof Error ? error.message : 'Could not open this folder.')
				})
		);

		return () => {
			current = false;
		};
	}, [localApi, path]);

	return listing && listing.path === path ? listing.result : loading;
}

export default function ProjectPicker({
	localApi,
	userId,
	reconnecting,
	projects,
	onClose,
	onSelect
}: {
	localApi: ProjectPickerLocalApi;
	userId: string | null;
	reconnecting?: string;
	projects: Pick<Project, 'workspacePath'>[];
	onClose: () => void;
	onSelect: (selection: ProjectSelection) => Promise<void>;
}) {
	const [step, setStep] = useState<Step>({ kind: 'find' });
	const [repository, setRepository] = useState('');
	const [visibility, setVisibility] = useState<RepositoryVisibility>('private');
	const [query, setQuery] = useState(() => (reconnecting ? folderName(reconnecting) : ''));
	const [openFolder, setOpenFolder] = useState<string | null>(null);
	const [movedIndex, setMovedIndex] = useState<number | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);

	const openerRef = useRef(
		document.activeElement instanceof HTMLElement ? document.activeElement : null
	);

	const submissionRef = useRef(0);

	const folders = useLocalFolders(localApi);
	const source = step.kind === 'find' ? null : step.source;
	const namingRepository = step.kind === 'name';
	const home = folders.status === 'ready' ? folders.value.homePath : null;
	const typed = query.trim();
	const typedPath = isPathQuery(typed) ? splitTypedPath(typed) : null;
	const browsePath = typedPath?.directory ?? openFolder;
	const filter = typedPath?.leaf ?? typed;
	const directory = useDirectory(localApi, namingRepository ? null : browsePath);
	const listing = directory.status === 'ready' ? directory.value : null;

	const addedPaths = useMemo(
		() => new Set(projects.map((project) => project.workspacePath)),
		[projects]
	);

	const repositoryPaths = useMemo(
		() =>
			new Set(
				folders.status === 'ready' ? folders.value.repositories.map((entry) => entry.fullPath) : []
			),
		[folders]
	);

	const verb = reconnecting ? 'Reconnect' : 'Add';
	const rows = browsePath === null ? searchRows() : directoryRows();
	const target = browsePath === null ? null : directoryTarget();
	const isHome = home !== null && listing?.parentPath === home;

	const prefersRow = filter ? !target?.exists : listing?.volumeList || (isHome && source === null);

	const activeIndex = Math.min(
		movedIndex ?? (browsePath === null || prefersRow ? 0 : -1),
		rows.length - 1
	);

	useEffect(() => {
		if (!namingRepository) inputRef.current?.focus();
	}, [namingRepository]);

	useEffect(
		() => () => {
			submissionRef.current += 1;
		},
		[]
	);

	function changeQuery(next: string) {
		setQuery(next);
		setMovedIndex(null);
		setError(null);
	}

	function open(path: string | null) {
		setOpenFolder(path);
		changeQuery('');
		inputRef.current?.focus();
	}

	function nameRepository(next: RepositorySource) {
		setStep({ kind: 'name', source: next });
		open(null);
	}

	function chooseDestination(next: RepositorySource) {
		setStep({ kind: 'destination', source: next });
		open(folders.status === 'ready' ? usualProjectsFolder(folders.value) : '~');
	}

	function goBack() {
		submissionRef.current += 1;
		setSubmitting(false);
		open(null);
		setStep(step.kind === 'destination' ? { kind: 'name', source: step.source } : { kind: 'find' });
	}

	async function submit(resolve: () => Promise<WorkspacePathResolution>) {
		if (submitting) return;
		const submission = ++submissionRef.current;
		setSubmitting(true);
		setError(null);

		try {
			const { workspacePath, displayName, repositoryKey } = await resolve();

			if (submission !== submissionRef.current) return;
			await onSelect({ workspacePath, displayName, repositoryKey });

			if (submission === submissionRef.current) onClose();
		} catch (submitError) {
			if (submission !== submissionRef.current) return;
			setError(submitError instanceof Error ? submitError.message : 'Could not add the project.');
			setSubmitting(false);
		}
	}

	function addFolder(workspacePath: string, createIfMissing = false) {
		return submit(() => localApi.resolveWorkspacePath({ workspacePath, createIfMissing }));
	}

	function submitTarget() {
		if (!target) return;

		if (source === null) {
			void addFolder(target.path, !target.exists);

			return;
		}

		void submit(async () => {
			if (userId === null) throw new Error('Sign in to use GitHub.');
			const parentPath = target.path;

			return source === 'clone'
				? localApi.cloneRepository({ userId, source: repository.trim(), parentPath })
				: localApi.createGitHubRepository({
						userId,
						name: repository.trim(),
						visibility,
						parentPath
					});
		});
	}

	function searchRows(): Row[] {
		const matches =
			folders.status !== 'ready'
				? []
				: typed
					? searchFolders(folders.value, typed)
					: folders.value.repositories
							.filter((entry) => !addedPaths.has(entry.fullPath))
							.map((entry) => ({ ...entry, isRepository: true }));

		const found = matches.map(({ name, fullPath, isRepository }): Row => {
			const added = addedPaths.has(fullPath);

			return {
				key: fullPath,
				Icon: isRepository ? FolderGit2 : Folder,
				name,
				detail: shortPath(fullPath, home ?? ''),
				tag: added ? 'Added' : undefined,
				action: added && !reconnecting ? 'Open' : verb,
				run: () => void addFolder(fullPath)
			};
		});

		if (reconnecting || !isRepositoryQuery(typed)) return found;

		return [
			...found,
			{
				key: 'clone',
				Icon: GitBranchPlus,
				name: `Clone ${typed}`,
				action: 'Choose where',
				run: () => {
					setRepository(typed);
					chooseDestination('clone');
				}
			}
		];
	}

	function directoryRows(): Row[] {
		if (!listing || listing.missing) return [];

		return filterEntries(listing.entries, filter).map(({ name, fullPath }) => ({
			key: `${name}:${fullPath}`,
			Icon: listing.volumeList ? HardDrive : repositoryPaths.has(fullPath) ? FolderGit2 : Folder,
			name,
			tag: addedPaths.has(fullPath) ? 'Added' : undefined,
			action: 'Look inside',
			run: () => open(fullPath)
		}));
	}

	function directoryTarget() {
		if (!listing || listing.volumeList) return null;

		const match = listing.missing
			? undefined
			: listing.entries.find((entry) => entry.name === filter);

		const path = match?.fullPath ?? joinPath(listing.parentPath, listing.missing, filter);

		return { path, exists: match !== undefined || (!listing.missing && !filter) };
	}

	const targetName = `“${breadcrumbs(target?.path ?? browsePath ?? '', home ?? '').at(-1)!.label}”`;

	const submitLabel =
		source === 'clone'
			? `Clone into ${targetName}`
			: source === 'create'
				? `Create in ${targetName}`
				: target && !target.exists
					? `Create ${targetName} and ${verb.toLowerCase()}`
					: `${verb} ${targetName}`;

	function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.nativeEvent.isComposing) return;

		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();

			if (rows.length === 0) return;
			const next = activeIndex + (event.key === 'ArrowDown' ? 1 : -1);
			const wrapped = next < 0 ? rows.length - 1 : next % rows.length;
			setMovedIndex(wrapped);
			document
				.getElementById(`project-picker-folder-${wrapped}`)
				?.scrollIntoView?.({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();

			if (submitting) return;
			const row = event.ctrlKey || event.metaKey ? undefined : rows[activeIndex];

			if (row) row.run();
			else submitTarget();
		} else if (event.key === 'Backspace' && query === '' && listing && home !== null) {
			event.preventDefault();
			const parent = breadcrumbs(listing.parentPath, home).at(-2);

			if (parent) open(parent.path);
		}
	}

	const title = reconnecting
		? `Reconnect ${reconnecting}`
		: source === 'clone'
			? 'Clone a repo'
			: source === 'create'
				? 'New GitHub repo'
				: 'Add project';

	const loadingRows =
		browsePath === null ? folders.status === 'loading' : directory.status === 'loading';

	const loadError =
		browsePath === null
			? folders.status === 'failed' && folders.message
			: directory.status === 'failed' && directory.message;

	const emptyMessage =
		browsePath !== null
			? target?.exists === false
				? 'This folder doesn’t exist yet.'
				: 'No folders in here.'
			: typed
				? `No folder named “${typed}” found. Try Browse, or paste its path.`
				: addedPaths.size > 0
					? 'Every repo found on this computer is already added. Search by name for any other folder.'
					: 'No Git repos found on this computer. Search by name for any other folder.';

	return (
		<MobileSelectorSheet
			title={title}
			className={`sm:inset-0 sm:m-auto sm:w-[min(40rem,calc(100%-2rem))] sm:rounded-2xl ${
				namingRepository ? 'sm:h-fit' : 'h-[85dvh] sm:h-[min(38rem,calc(100dvh-4rem))]'
			}`}
			returnFocusRef={openerRef}
			onDismiss={onClose}
			footer={
				!namingRepository &&
				browsePath !== null &&
				!listing?.volumeList && (
					<div className="flex justify-end">
						<button
							type="button"
							className="bg-primary text-primary-foreground focus-visible:ring-ring flex h-10 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-4 text-sm outline-none focus-visible:ring-2 disabled:cursor-default disabled:opacity-50"
							disabled={!target || submitting}
							onClick={submitTarget}
						>
							<span className="truncate">{submitLabel}</span>
							{submitting ? (
								<LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
							) : (
								activeIndex < 0 && (
									<CornerDownLeft className="size-3.5 shrink-0" aria-hidden="true" />
								)
							)}
						</button>
					</div>
				)
			}
		>
			{step.kind === 'name' ? (
				<RepositoryForm
					source={step.source}
					repository={repository}
					visibility={visibility}
					signedIn={userId !== null}
					onRepositoryChange={setRepository}
					onVisibilityChange={setVisibility}
					onBack={goBack}
					onNext={() => chooseDestination(step.source)}
				/>
			) : (
				<>
					<div className="bg-popover sticky top-0 z-10 space-y-3 pb-3">
						<label className="border-border bg-hover-fill focus-within:border-ring flex h-11 items-center gap-2.5 rounded-xl border px-3">
							<Search className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
							<input
								ref={inputRef}
								role="combobox"
								aria-label="Find a folder"
								aria-expanded="true"
								aria-autocomplete="list"
								aria-controls="project-picker-folders"
								aria-activedescendant={
									activeIndex < 0 ? undefined : `project-picker-folder-${activeIndex}`
								}
								className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm"
								placeholder={
									openFolder !== null
										? 'Filter, or name a new folder'
										: reconnecting
											? 'Search, or paste a path'
											: 'Search, or paste a path or Git URL'
								}
								value={query}
								autoComplete="off"
								autoCapitalize="off"
								spellCheck={false}
								onChange={(event) => changeQuery(event.currentTarget.value)}
								onKeyDown={handleKeyDown}
							/>
							{(loadingRows || (submitting && browsePath === null)) && (
								<LoaderCircle
									className="text-muted-foreground size-4 shrink-0 animate-spin"
									aria-hidden="true"
								/>
							)}
						</label>
						{browsePath === null ? (
							<div className="flex flex-wrap gap-2">
								<SourceButton Icon={FolderOpen} onClick={() => open(home ?? '~')}>
									Browse
								</SourceButton>
								{!reconnecting && (
									<>
										<SourceButton Icon={GitBranchPlus} onClick={() => nameRepository('clone')}>
											Clone a repo
										</SourceButton>
										<SourceButton Icon={Plus} onClick={() => nameRepository('create')}>
											New GitHub repo
										</SourceButton>
									</>
								)}
							</div>
						) : (
							<div className="flex min-w-0 items-center gap-1">
								<BackButton onClick={goBack} />
								<nav
									aria-label="Folder path"
									className="flex min-w-0 flex-1 items-center overflow-x-auto text-[13px]"
								>
									{breadcrumbs(listing?.parentPath ?? COMPUTER_PATH, home ?? '').map(
										(crumb, index, crumbs) => (
											<span key={crumb.path} className="flex shrink-0 items-center">
												{index > 0 && (
													<ChevronRight
														className="text-muted-foreground size-3.5"
														aria-hidden="true"
													/>
												)}
												<button
													type="button"
													aria-current={index === crumbs.length - 1 ? 'location' : undefined}
													className="text-muted-foreground aria-[current]:text-foreground hover:bg-hover-fill focus-visible:ring-ring cursor-pointer rounded-md px-1.5 py-1 outline-none focus-visible:ring-2"
													onClick={() => open(crumb.path)}
												>
													{crumb.label}
												</button>
											</span>
										)
									)}
								</nav>
							</div>
						)}
						{error && (
							<p role="alert" className="text-destructive px-1 text-sm">
								{error}
							</p>
						)}
					</div>
					{browsePath === null && !typed && rows.length > 0 && (
						<h3 className="text-muted-foreground px-3 pb-1 text-[13px]">
							Git repos on this computer
						</h3>
					)}
					<RowList rows={rows} activeIndex={activeIndex} onActivate={setMovedIndex} />
					{rows.length === 0 && (
						<p
							role={loadError ? 'alert' : undefined}
							className={`px-3 py-6 text-center text-sm ${
								loadError ? 'text-destructive' : 'text-muted-foreground'
							}`}
						>
							{loadError ||
								(loadingRows
									? browsePath === null
										? 'Looking for projects…'
										: 'Opening folder…'
									: emptyMessage)}
						</p>
					)}
				</>
			)}
		</MobileSelectorSheet>
	);
}
