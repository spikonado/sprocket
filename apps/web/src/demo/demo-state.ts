import type { Doc, Id } from '@convex/_generated/dataModel';
import type { api } from '@convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import {
	AGENT_DECIDE_OPTION_ID,
	finalizeQuestionOptions,
	formatQuestionContinuationPrompt,
	normalizeQuestionAnswer
} from '@convex/lib/agentQuestions';
import { INBOX_STATES, storedInbox, type Inbox, type InboxState } from '@convex/lib/inboxState';
import { reasoningEffortIds, type SupportedReasoningEffort } from '@convex/lib/models';
import type { TokenUsageTotals } from '@convex/lib/validators';
import { fetchGatewayModelCatalog, type ModelCatalog } from '$lib/chat/model-catalog';
import type { PendingAgentQuestion } from '$lib/components/home/prompt-composer';
import { fixtureId } from '$lib/convex-test-client';
import type { InboxSectionData } from '$lib/project/inbox';
import type { ThreadTreeSummary } from '$lib/project/useThreadTree';
import type { Store } from '$lib/store';
import { DOWNLOAD_URL, previewReply } from './fixtures/preview-reply';
import type { DemoProject } from './fixtures/demo-project';
import { prompt, recordRun, type Step } from './fixtures/rows';
import type { DemoQuestion, DemoThread, TranscriptFixture } from './fixtures/types';
import { runUsage } from './fixtures/usage';
import { playRun } from './play-run';
import { DemoTranscripts } from './transcript-api';

type Thread = Doc<'threadRecords'>;

export type RunState =
	| { status: 'idle' }
	| { status: 'unopened'; steps: Step[]; shows: 'working' | 'paying' | 'waiting' | 'idle' }
	| { status: 'running'; runId: string; abort: AbortController }
	| { status: 'paying'; runId: string; abort: AbortController; purchase: Purchase }
	| {
			status: 'waiting';
			question: PendingAgentQuestion;
			continueWith: DemoQuestion['continueWith'];
	  };

type Purchase = FunctionReturnType<typeof api.payments.pendingThreadApprovals>[number];

type ThreadState = {
	record: Thread;
	run: RunState;
	runIds: string[];
	/** Asked once the opening run finishes. */
	question?: DemoQuestion;
	purchase?: DemoThread['purchase'];
};

/** A finished run's transcript, or `null` while it plays. */
type RunRecord = { model: string; fixture: TranscriptFixture | null };

export type CatalogState =
	{ status: 'loading' } | { status: 'ready'; catalog: ModelCatalog } | { status: 'failed' };

const USER_ID = 'demo-user';
const TITLE_CHARS = 48;

export function isWorking(run: RunState) {
	return (
		run.status === 'running' ||
		run.status === 'paying' ||
		(run.status === 'unopened' && (run.shows === 'working' || run.shows === 'paying'))
	);
}

function isWaiting(run: RunState) {
	return (
		run.status === 'waiting' ||
		run.status === 'paying' ||
		(run.status === 'unopened' && (run.shows === 'waiting' || run.shows === 'paying'))
	);
}

function reasoningEffort(effort: string): SupportedReasoningEffort {
	return reasoningEffortIds.find((id) => id === effort) ?? 'medium';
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

function waitingRun({ questionId, question, options, continueWith }: DemoQuestion): RunState {
	return {
		status: 'waiting',
		question: { questionId, question, options: finalizeQuestionOptions(options) },
		continueWith
	};
}

function initialRun(thread: DemoThread): RunState {
	const shows = thread.working
		? thread.purchase
			? 'paying'
			: 'working'
		: thread.question
			? 'waiting'
			: 'idle';

	return { status: 'unopened', steps: thread.steps, shows };
}

/** The threads, runs and usage a signed-in user's Convex deployment would hold, kept in memory. */
export class DemoState implements Store<number> {
	readonly userId = USER_ID;
	readonly transcripts = new DemoTranscripts();
	#threads = new Map<string, ThreadState>();
	#runs = new Map<string, RunRecord>();
	#catalog: CatalogState = { status: 'loading' };
	#cache = new Map<string, unknown>();
	#listeners = new Set<() => void>();
	#version = 0;
	#created = 0;

	constructor(projects: DemoProject[]) {
		const now = Date.now();

		const threads = projects.flatMap(({ project, threads }) =>
			threads.map((thread) => ({ thread, repositoryKey: project.repositoryKey }))
		);

		for (const { thread, repositoryKey } of threads) {
			const lastMessageAt = now - thread.minutesAgo * 60_000;
			const run = initialRun(thread);

			const record: Thread = {
				_id: fixtureId<'threadRecords'>(thread.id),
				_creationTime: lastMessageAt,
				completionProvider: 'spikonado',
				userId: USER_ID,
				status: isWorking(run) ? 'running' : 'completed',
				repositoryKey,
				title: thread.title,
				selectedModel: thread.model,
				reasoningEffort: thread.effort,
				serviceTier: 'standard',
				lastMessageAt
			};

			if (thread.parentId) record.parentThreadId = fixtureId<'threadRecords'>(thread.parentId);

			if (thread.settled) record.archivedAt = lastMessageAt;
			this.#threads.set(thread.id, {
				run,
				runIds: [],
				record,
				question: thread.question,
				purchase: thread.purchase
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

		return tree.some(isWorking) && !tree.some(isWaiting) ? 'working' : stored;
	}

	children(threadId: string): Thread[] {
		return this.#cached(`children:${threadId}`, () =>
			this.#records().filter((thread) => thread.parentThreadId === threadId)
		);
	}

	treeSummary(threadId: string): ThreadTreeSummary {
		return this.#cached(`summary:${threadId}`, () => {
			const descendants = this.#descendants(threadId).map((id) => this.run(id));
			const own = this.run(threadId);
			const descendantsActive = descendants.some((run) => isWorking(run) || isWaiting(run));
			const waitingForInput = isWaiting(own);

			return {
				workingDescendantCount: descendants.filter(isWorking).length,
				descendantCount: descendants.length,
				anyActive: descendantsActive || waitingForInput || isWorking(own),
				descendantsActive,
				waitingForInput
			};
		});
	}

	get catalog(): CatalogState {
		return this.#catalog;
	}

	async loadCatalog() {
		this.#setCatalog({ status: 'loading' });

		try {
			const catalog = await fetchGatewayModelCatalog(import.meta.env.PUBLIC_MODEL_GATEWAY_URL);

			this.#setCatalog({ status: 'ready', catalog });
		} catch {
			this.#setCatalog({ status: 'failed' });
		}
	}

	runUsage(runId: string): TokenUsageTotals[] {
		return this.#cached(`run-usage:${runId}`, () => {
			const run = this.#runs.get(runId);
			const catalog = this.#catalog.status === 'ready' ? this.#catalog.catalog : undefined;

			return run?.fixture ? [runUsage(run.model, run.fixture, catalog)] : [];
		});
	}

	pendingPurchases(threadId: string): Purchase[] {
		return this.#cached(`purchases:${threadId}`, () => {
			const run = this.run(threadId);

			return run.status === 'paying' ? [run.purchase] : [];
		});
	}

	threadUsage(threadId: string) {
		return this.#cached(`usage:${threadId}`, () => ({
			totals: this.#threadTotals(threadId),
			subagents: this.#descendants(threadId).map((id) => ({
				threadId: fixtureId<'threadRecords'>(id),
				title: this.record(id)?.title,
				totals: this.#threadTotals(id)
			}))
		}));
	}

	setInbox(threadId: string, inbox: Inbox) {
		this.#patch(threadId, {
			inbox,
			archivedAt: inbox.state === 'settled' ? inbox.settledAt : undefined
		});
	}

	snooze(threadId: string, wakeAt: number) {
		this.setInbox(threadId, { state: 'snoozed', wakeAt });

		setTimeout(() => {
			const record = this.record(threadId);
			const inbox = record && storedInbox(record);

			if (inbox?.state !== 'snoozed' || inbox.wakeAt !== wakeAt) return;
			this.#patch(threadId, { inbox: { state: 'unsettled' }, lastMessageAt: Date.now() });
		}, wakeAt - Date.now());
	}

	rename(threadId: string, title: string) {
		this.#patch(threadId, { title });
	}

	delete(threadId: string) {
		for (const id of [threadId, ...this.#descendants(threadId)]) {
			for (const runId of this.#threads.get(id)?.runIds ?? []) this.#runs.delete(runId);
			this.#threads.delete(id);
		}

		this.#changed();
	}

	open(threadId: string) {
		const run = this.run(threadId);

		if (run.status === 'unopened') void this.#play(threadId, run.steps);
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
		void this.#play(id, previewReply(text));

		return id;
	}

	answer(threadId: string, optionId: string | null, text: string) {
		const run = this.run(threadId);

		if (run.status !== 'waiting') return;

		const answer = normalizeQuestionAnswer({
			options: run.question.options,
			optionId: optionId ?? undefined,
			text
		});

		this.#wakeRoot(threadId);
		void this.#play(threadId, [
			prompt(formatQuestionContinuationPrompt([{ question: run.question.question, answer }])),
			...run.continueWith(answer)
		]);
	}

	skipQuestion(threadId: string) {
		this.answer(threadId, AGENT_DECIDE_OPTION_ID, '');
	}

	cancel(threadId: string) {
		const run = this.run(threadId);

		if (run.status === 'running' || run.status === 'paying') run.abort.abort();
	}

	async #play(threadId: string, steps: Step[]) {
		const thread = this.#threads.get(threadId);

		if (!thread) return;
		const runId = `run-${threadId}-${this.#runs.size}`;
		const fixture = recordRun(runId, steps);
		const abort = new AbortController();

		this.#runs.set(runId, { model: thread.record.selectedModel, fixture: null });
		this.#set(threadId, {
			run: { status: 'running', runId, abort },
			runIds: [...thread.runIds, runId],
			record: { ...thread.record, status: 'running' }
		});

		const played = await playRun(this.transcripts, threadId, fixture, abort.signal, () =>
			this.#awaitApproval(threadId, runId, abort)
		);

		this.#runs.set(runId, { model: thread.record.selectedModel, fixture: played });

		const record = this.record(threadId) ?? thread.record;
		const { question } = this.#threads.get(threadId) ?? thread;

		this.#set(threadId, {
			run: question && !abort.signal.aborted ? waitingRun(question) : { status: 'idle' },
			question: undefined,
			record: { ...record, status: abort.signal.aborted ? 'cancelled' : 'completed' }
		});
	}

	#awaitApproval(threadId: string, runId: string, abort: AbortController) {
		const thread = this.#threads.get(threadId);

		if (!thread?.purchase) return;
		const { merchant, amountCents, currency } = thread.purchase;

		const purchase: Purchase = {
			_id: fixtureId<'purchases'>(`purchase-${runId}`),
			threadId: thread.record._id,
			merchant,
			amount: amountCents,
			currency,
			status: 'awaiting_approval',
			createdAt: Date.now(),
			approvalUrl: DOWNLOAD_URL
		};

		this.#set(threadId, { run: { status: 'paying', runId, abort, purchase } });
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
			runIds: [],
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

	#threadTotals(threadId: string) {
		return (this.#threads.get(threadId)?.runIds ?? []).flatMap((runId) => this.runUsage(runId));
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
