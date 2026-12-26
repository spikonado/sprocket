import type { Doc, Id } from '@convex/_generated/dataModel';
import {
	INBOX_STATES,
	inboxMove,
	storedInbox,
	type Inbox,
	type InboxState
} from '@convex/lib/inboxState';
import { reasoningEffortIds, type SupportedReasoningEffort } from '@convex/lib/models';
import { fetchGatewayModelCatalog, type ModelCatalog } from '$lib/chat/model-catalog';
import { fixtureId } from '$lib/convex-test-client';
import type { InboxSectionData } from '$lib/project/inbox';
import type { ThreadTreeSummary } from '$lib/project/useThreadTree';
import type { Store } from '$lib/store';
import { previewReply } from './fixtures/preview-reply';
import type { DemoProject } from './fixtures/demo-project';
import { recordRun, type Step } from './fixtures/rows';
import type { DemoResult, DemoTurn } from './fixtures/types';
import { playRun, type ReplayApproval } from './play-run';
import { DemoTranscripts } from './transcript-api';

type Thread = Doc<'threadRecords'>;

export type RunState =
	| { status: 'idle' }
	| { status: 'unopened'; turns: DemoTurn[] }
	| {
			status: 'running';
			runId: string;
			stop: AbortController;
			skip: AbortController;
			approval?: ReplayApproval;
	  };

type ThreadState = {
	record: Thread;
	run: RunState;
	/** Turns the visitor plays by sending each one's prompt. */
	upcoming: DemoTurn[];
	result?: DemoResult;
};

/** The thread that plays live, one turn at a time, once `start` resolves. */
export type Replay = { threadId: string; start: Promise<void> };

export type CatalogState =
	{ status: 'loading' } | { status: 'ready'; catalog: ModelCatalog } | { status: 'failed' };

const USER_ID = 'demo-user';
const TITLE_CHARS = 48;

export function isWorking(run: RunState) {
	return run.status === 'running';
}

function reasoningEffort(effort: string): SupportedReasoningEffort {
	return reasoningEffortIds.find((id) => id === effort) ?? 'medium';
}

function promptOf(turn: DemoTurn | undefined) {
	return turn?.steps.find((step) => step.kind === 'prompt')?.text;
}

function byRecency(left: Thread, right: Thread) {
	return right.lastMessageAt - left.lastMessageAt;
}

function wakeAt(thread: Thread) {
	const inbox = storedInbox(thread);

	return inbox.state === 'snoozed' ? inbox.wakeAt : 0;
}

function bySoonestWake(left: Thread, right: Thread) {
	return wakeAt(left) - wakeAt(right);
}

function section(state: InboxState, rows: Thread[]): InboxSectionData {
	return { state, rows, loading: false, canLoadMore: false, loadMore() {} };
}

/** The threads and runs a signed-in user's Convex deployment would hold, kept in memory. */
export class DemoState implements Store<number> {
	readonly userId = USER_ID;
	readonly transcripts = new DemoTranscripts();
	readonly #replay: Replay;
	#threads = new Map<string, ThreadState>();
	#runCount = 0;
	#catalog: CatalogState = { status: 'loading' };
	#cache = new Map<string, unknown>();
	#listeners = new Set<() => void>();
	#version = 0;
	#created = 0;

	constructor(projects: DemoProject[], replay: Replay) {
		const now = Date.now();
		this.#replay = replay;

		const threads = projects.flatMap(({ project, threads }) =>
			threads.map((thread) => ({ thread, repositoryKey: project.repositoryKey }))
		);

		for (const { thread, repositoryKey } of threads) {
			const lastMessageAt = now - thread.minutesAgo * 60_000;

			const record: Thread = {
				_id: fixtureId<'threadRecords'>(thread.id),
				_creationTime: lastMessageAt,
				completionProvider: 'spikonado',
				userId: USER_ID,
				status: 'completed',
				repositoryKey,
				title: thread.title,
				selectedModel: thread.model,
				reasoningEffort: thread.effort,
				serviceTier: 'standard',
				lastMessageAt
			};

			if (thread.parentId) record.parentThreadId = fixtureId<'threadRecords'>(thread.parentId);
			this.#threads.set(thread.id, {
				run: { status: 'unopened', turns: thread.turns },
				upcoming: [],
				result: thread.result,
				record
			});
		}
	}

	getSnapshot = () => this.#version;

	subscribe = (listener: () => void) => {
		this.#listeners.add(listener);

		return () => {
			this.#listeners.delete(listener);
		};
	};

	record(threadId: string): Thread | undefined {
		return this.#threads.get(threadId)?.record;
	}

	run(threadId: string): RunState {
		return this.#threads.get(threadId)?.run ?? { status: 'idle' };
	}

	result(threadId: string) {
		return this.#threads.get(threadId)?.result;
	}

	nextPrompt(threadId: string) {
		return promptOf(this.#threads.get(threadId)?.upcoming[0]);
	}

	promptsLeft(threadId: string) {
		return this.#threads.get(threadId)?.upcoming.length ?? 0;
	}

	sections(search: string, repositoryKeys: string[]): InboxSectionData[] {
		const query = search.trim().toLowerCase();

		return this.#cached(`sections:${repositoryKeys.join(' ')}:${query}`, () => {
			const inProjects = (thread: Thread) =>
				repositoryKeys.length === 0 || repositoryKeys.includes(thread.repositoryKey);

			const matches = (thread: Thread) =>
				(thread.title ?? '').toLowerCase().includes(query) ||
				this.children(thread._id).some(matches);

			const roots = this.#records().filter(
				(thread) => thread.parentThreadId === undefined && inProjects(thread) && matches(thread)
			);

			const grouped = Object.groupBy(roots, (thread) => this.#inboxState(thread));
			grouped.snoozed?.sort(bySoonestWake);

			return INBOX_STATES.map((state) => section(state, grouped[state] ?? []));
		});
	}

	#inboxState(thread: Thread): InboxState {
		const stored = storedInbox(thread).state;

		// Fixture playback on open isn't a new run, so it doesn't wake a snoozed thread.
		if (stored === 'snoozed') return stored;

		const tree = [thread._id, ...this.#descendants(thread._id)].map((id) => this.run(id));

		return tree.some(isWorking) ? 'working' : stored;
	}

	children(threadId: string): Thread[] {
		return this.#cached(`children:${threadId}`, () =>
			this.#records().filter((thread) => thread.parentThreadId === threadId)
		);
	}

	treeSummary(threadId: string): ThreadTreeSummary {
		return this.#cached(`summary:${threadId}`, () => {
			const descendants = this.#descendants(threadId).map((id) => this.run(id));
			const descendantsActive = descendants.some(isWorking);

			return {
				workingDescendantCount: descendants.filter(isWorking).length,
				descendantCount: descendants.length,
				anyActive: descendantsActive || isWorking(this.run(threadId)),
				descendantsActive,
				waitingForInput: false
			};
		});
	}

	get catalog(): CatalogState {
		return this.#catalog;
	}

	async loadCatalog() {
		this.#setCatalog({ status: 'loading' });

		try {
			const catalog = await fetchGatewayModelCatalog();

			this.#setCatalog({ status: 'ready', catalog });
		} catch {
			this.#setCatalog({ status: 'failed' });
		}
	}

	setInbox(threadId: string, inbox: Inbox) {
		const record = this.record(threadId);

		if (record) this.#patch(threadId, inboxMove(record, inbox));
	}

	snooze(threadId: string, wakeAt: number) {
		this.setInbox(threadId, { state: 'snoozed', wakeAt });

		setTimeout(() => {
			const record = this.record(threadId);
			const inbox = record && storedInbox(record);

			if (inbox?.state !== 'snoozed' || inbox.wakeAt !== wakeAt) return;
			this.setInbox(threadId, { state: 'unsettled' });
		}, wakeAt - Date.now());
	}

	rename(threadId: string, title: string) {
		this.#patch(threadId, { title });
	}

	delete(threadId: string) {
		for (const id of [threadId, ...this.#descendants(threadId)]) {
			this.#threads.delete(id);
		}

		this.#changed();
	}

	/** Loads the thread's turns as finished runs, or plays the first if this is the replayed thread. */
	open(threadId: string) {
		const run = this.run(threadId);

		if (run.status !== 'unopened') return;

		if (threadId === this.#replay.threadId) {
			this.#set(threadId, { run: { status: 'idle' }, upcoming: run.turns });
			void this.#replay.start.then(() => {
				const thread = this.#threads.get(threadId);
				const untouched = thread?.run.status === 'idle' && thread.upcoming === run.turns;

				if (untouched) this.#playNext(threadId);
			});

			return;
		}

		for (const { steps } of run.turns) this.#load(threadId, steps);
		this.#set(threadId, { run: { status: 'idle' } });
	}

	submitPrompt(
		threadId: Id<'threadRecords'> | null,
		repositoryKey: string,
		text: string,
		model: string,
		effort: string
	): Id<'threadRecords'> {
		const id = threadId ?? this.#createThread(repositoryKey, text, model, effort);
		this.#patch(id, { selectedModel: model, reasoningEffort: reasoningEffort(effort) });
		this.#wakeRoot(id);

		if (text === this.nextPrompt(id)) this.#playNext(id);
		else void this.#play(id, previewReply(text));

		return id;
	}

	cancel(threadId: string) {
		const run = this.run(threadId);

		if (run.status === 'running') run.stop.abort();
	}

	skip(threadId: string) {
		const run = this.run(threadId);

		if (run.status === 'running') run.skip.abort();
	}

	#load(threadId: string, steps: Step[]) {
		this.transcripts.load(threadId, recordRun(`run-${threadId}-${this.#runCount++}`, steps));
	}

	#playNext(threadId: string) {
		const [turn, ...upcoming] = this.#threads.get(threadId)?.upcoming ?? [];

		if (!turn) return;
		this.#set(threadId, { upcoming });
		void this.#play(threadId, turn.steps);
	}

	async #play(threadId: string, steps: Step[]) {
		const thread = this.#threads.get(threadId);

		if (!thread) return;
		const runId = `run-${threadId}-${this.#runCount++}`;
		const fixture = recordRun(runId, steps);
		const stop = new AbortController();
		const skip = new AbortController();
		const run = { status: 'running', runId, stop, skip } as const;
		const playback = { stop: stop.signal, skip: skip.signal };

		this.#set(threadId, {
			run,
			record: { ...thread.record, status: 'running' }
		});

		await playRun(this.transcripts, threadId, fixture, playback, (approval) => {
			this.#set(threadId, { run: { ...run, approval } });
		});

		const record = this.record(threadId) ?? thread.record;

		this.#set(threadId, {
			run: { status: 'idle' },
			record: { ...record, status: stop.signal.aborted ? 'cancelled' : 'completed' }
		});
	}

	#createThread(
		repositoryKey: string,
		text: string,
		model: string,
		effort: string
	): Id<'threadRecords'> {
		const now = Date.now();
		const id = fixtureId<'threadRecords'>(`new-thread-${++this.#created}`);
		const title = text.trim().split('\n', 1)[0].slice(0, TITLE_CHARS) || 'New thread';

		this.#threads.set(id, {
			run: { status: 'idle' },
			upcoming: [],
			record: {
				_id: id,
				_creationTime: now,
				completionProvider: 'spikonado',
				userId: USER_ID,
				status: 'queued',
				repositoryKey,
				title,
				selectedModel: model,
				reasoningEffort: reasoningEffort(effort),
				serviceTier: 'standard',
				lastMessageAt: now
			}
		});

		return id;
	}

	#records() {
		return [...this.#threads.values()].map((thread) => thread.record).sort(byRecency);
	}

	#descendants(threadId: string): string[] {
		return this.children(threadId).flatMap((child) => [child._id, ...this.#descendants(child._id)]);
	}

	#wakeRoot(threadId: string) {
		let root = this.record(threadId);

		while (root?.parentThreadId) root = this.record(root.parentThreadId);

		if (root && storedInbox(root).state === 'snoozed') {
			this.setInbox(root._id, { state: 'unsettled' });
		}
	}

	#patch(threadId: string, patch: Partial<Thread>) {
		const record = this.record(threadId);

		if (record) this.#set(threadId, { record: { ...record, ...patch } });
	}

	#set(threadId: string, update: Partial<ThreadState>) {
		const thread = this.#threads.get(threadId);

		if (!thread) return;
		this.#threads.set(threadId, { ...thread, ...update });
		this.#changed();
	}

	#setCatalog(catalog: CatalogState) {
		this.#catalog = catalog;
		this.#changed();
	}

	#changed() {
		this.#cache.clear();
		this.#version += 1;

		for (const listener of this.#listeners) listener();
	}

	#cached<T>(key: string, compute: () => T): T {
		if (!this.#cache.has(key)) this.#cache.set(key, compute());

		// oxlint-disable-next-line typescript/consistent-type-assertions -- each key always stores the value its one caller computes.
		return this.#cache.get(key) as T;
	}
}
