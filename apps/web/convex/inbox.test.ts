import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { InboxState, Settlement } from './lib/inboxState';
import {
	createQueuedRun,
	initConvexTest,
	seedOwnedThread,
	seedThreadRecord,
	settledFields
} from './test.setup';

describe('thread inbox', () => {
	it('lists each section across selected projects and keeps working and snoozed threads in the legacy unsettled list', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t);
		const second = await seedThreadRecord(t, subject, 'beta');
		const working = await seedThreadRecord(t, subject, 'beta');
		const wakesLater = await seedThreadRecord(t, subject, 'alpha');
		const wakesSooner = await seedThreadRecord(t, subject, 'beta');
		const excluded = await seedThreadRecord(t, subject, 'excluded');
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, { lastMessageAt: 10 });
			await ctx.db.patch('threadRecords', second, { lastMessageAt: 20, ...settledFields(30) });
			await ctx.db.patch('threadRecords', working, {
				lastMessageAt: 15,
				inbox: { state: 'working' }
			});
			await ctx.db.patch('threadRecords', wakesLater, { inbox: { state: 'snoozed', wakeAt: 200 } });
			await ctx.db.patch('threadRecords', wakesSooner, {
				inbox: { state: 'snoozed', wakeAt: 100 }
			});
			await ctx.db.patch('threadRecords', excluded, { lastMessageAt: 40 });
		});

		const list = async (args: { section: InboxState } | { state: Settlement }) =>
			(
				await asUser.query(api.inbox.list, {
					...args,
					repositoryKeys: ['alpha', 'beta'],
					paginationOpts: { numItems: 10, cursor: null }
				})
			).page.map((thread) => thread._id);

		expect(await list({ section: 'unsettled' })).toEqual([threadId]);
		expect(await list({ section: 'working' })).toEqual([working]);
		expect(await list({ section: 'snoozed' })).toEqual([wakesSooner, wakesLater]);
		expect(await list({ section: 'settled' })).toEqual([second]);
		expect(await list({ state: 'unsettled' })).toEqual([
			wakesLater,
			wakesSooner,
			working,
			threadId
		]);
		expect(await list({ state: 'settled' })).toEqual([second]);

		const overview = await asUser.query(api.inbox.overview, {
			repositoryKeys: ['alpha', 'beta', 'alpha'],
			query: '  '
		});

		expect(overview.map(({ state, rows }) => [state, rows.map((row) => row._id)])).toEqual([
			['unsettled', [threadId]],
			['working', [working]],
			['snoozed', [wakesSooner, wakesLater]],
			['settled', [second]]
		]);
	});

	it('lists root threads whose own or subagent titles match a search', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t);
		const child = await seedThreadRecord(t, subject, 'alpha');
		const settled = await seedThreadRecord(t, subject, 'alpha');
		await seedThreadRecord(t, subject, 'alpha');
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, { title: 'Plan the release' });
			await ctx.db.patch('threadRecords', child, {
				parentThreadId: threadId,
				title: 'Fix the sidebar test'
			});
			await ctx.db.patch('threadRecords', settled, {
				title: 'Sidebar redesign',
				...settledFields(1)
			});
		});

		const search = async (state: 'unsettled' | 'settled') =>
			(
				await asUser.query(api.inbox.list, {
					state,
					repositoryKeys: ['alpha'],
					query: ' sidebar ',
					paginationOpts: { numItems: 10, cursor: null }
				})
			).page.map((thread) => thread._id);

		expect(await search('unsettled')).toEqual([threadId]);
		expect(await search('settled')).toEqual([settled]);

		const overview = await asUser.query(api.inbox.overview, {
			repositoryKeys: ['alpha'],
			query: ' sidebar '
		});

		expect(overview.map(({ rows }) => rows.map((row) => row._id))).toEqual([
			[threadId],
			[],
			[],
			[settled]
		]);
	});

	it.each([undefined, 'rover'])(
		'continues a section across projects without repeating the overview (query: %s)',
		async (query) => {
			const t = initConvexTest();
			const { asUser, subject } = await seedOwnedThread(t);
			const args = { repositoryKeys: ['alpha', 'beta'], query };
			const section = 'snoozed';

			for (let i = 0; i < 14; i++) {
				const id = await seedThreadRecord(t, subject, i % 2 ? 'alpha' : 'beta');

				await t.run((ctx) =>
					ctx.db.patch('threadRecords', id, {
						title: 'Rover',
						inbox: { state: section, wakeAt: 100 + i }
					})
				);
			}

			const all = await asUser.query(api.inbox.list, {
				...args,
				section,
				paginationOpts: { numItems: query ? 1 : 20, cursor: null }
			});

			expect(all.page).toHaveLength(14);
			expect(all.isDone).toBe(true);

			const preview = async () =>
				(await asUser.query(api.inbox.overview, args)).find((page) => page.state === section)!;

			const first = await preview();
			expect(first.rows).toEqual(all.page.slice(0, 10));
			expect(first.canLoadMore).toBe(true);

			const more = (cursor: string | null) =>
				asUser.query(api.inbox.list, {
					...args,
					section,
					after: first.continueCursor!,
					paginationOpts: { numItems: 3, cursor }
				});

			const second = await more(null);
			expect(second.page).toEqual(all.page.slice(10, 13));
			const last = await more(second.continueCursor);
			expect(last.page).toEqual(all.page.slice(13));
			expect(last.isDone).toBe(true);

			await t.run(async (ctx) => {
				for (const row of all.page.slice(10)) {
					await ctx.db.patch('threadRecords', row._id, settledFields(1));
				}
			});

			expect(await preview()).toMatchObject({ canLoadMore: false, continueCursor: null });
		}
	);

	it('keeps another account out of the requested project stream', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		await seedThreadRecord(t, 'user_bob', 'alpha');

		const result = await asUser.query(api.inbox.list, {
			state: 'unsettled',
			repositoryKeys: ['alpha'],
			paginationOpts: { numItems: 10, cursor: null }
		});

		expect(result.page.map((thread) => thread._id)).toEqual([threadId]);

		const args = { repositoryKeys: ['alpha'] };
		const overview = await asUser.query(api.inbox.overview, args);

		expect(overview.flatMap(({ rows }) => rows.map((row) => row._id))).toEqual([threadId]);
		await expect(t.query(api.inbox.overview, args)).rejects.toThrow('Authentication required.');
	});

	it('accepts 200 distinct projects after removing duplicates', async () => {
		const t = initConvexTest();
		const { asUser } = await seedOwnedThread(t);
		const repositoryKeys = Array.from({ length: 200 }, (_, index) => `project-${index}`);

		const result = await asUser.query(api.inbox.list, {
			state: 'unsettled',
			repositoryKeys: [...repositoryKeys, ...repositoryKeys],
			paginationOpts: { numItems: 10, cursor: null }
		});

		expect(result.page).toEqual([]);
	});

	it('rejects enough projects to exhaust query resources', async () => {
		const t = initConvexTest();
		const { asUser } = await seedOwnedThread(t);
		const repositoryKeys = Array.from({ length: 201 }, (_, index) => `project-${index}`);

		await expect(
			asUser.query(api.inbox.list, {
				state: 'unsettled',
				repositoryKeys,
				paginationOpts: { numItems: 10, cursor: null }
			})
		).rejects.toThrow('Choose at most 200 projects.');
		await expect(asUser.query(api.inbox.overview, { repositoryKeys })).rejects.toThrow(
			'Choose at most 200 projects.'
		);
	});

	it('settles and unsettles an idle thread', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await asUser.mutation(api.threads.settle, { threadId });
		expect((await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.archivedAt).toBeTypeOf(
			'number'
		);

		await asUser.mutation(api.threads.unsettle, { threadId });
		expect(
			(await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.archivedAt
		).toBeUndefined();
	});

	it('keeps the settle time when settling a settled thread again', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		await t.run((ctx) => ctx.db.patch('threadRecords', threadId, settledFields(1)));

		await asUser.mutation(api.threads.settle, { threadId });
		expect((await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.archivedAt).toBe(1);
	});

	it.each(['queued', 'running'] as const)('refuses to settle a %s thread', async (status) => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'inbox-settle-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'inbox-active', executionSecret);

		if (status === 'running') {
			await asUser.mutation(api.agentRuntime.start, {
				runId,
				executionSecret,
				claimId: 'inbox-claim'
			});
		}

		await expect(asUser.mutation(api.threads.settle, { threadId })).rejects.toThrow('active work');
	});

	it('settles question-waiting work only after Stop', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const runId = await t.run(async (ctx) => {
			const run = await ctx.db
				.query('runs')
				.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
				.first();

			if (!run) throw new Error('Missing fixture run.');

			const jobId = await ctx.db.insert('executorJobs', {
				threadId,
				runId: run._id,
				kind: 'ask_question',
				toolInvocationId: 'test-invocation-inbox-question',
				payload: { question: 'Choose?', options: [] },
				hidden: false,
				status: 'claimed',
				enqueuedAt: 1,
				sequence: 1
			});

			await ctx.db.insert('agentQuestions', {
				threadId,
				runId: run._id,
				jobId,
				question: 'Choose?',
				options: [],
				status: 'pending',
				timeoutAt: Date.now() + 60_000,
				sequence: 1
			});

			return run._id;
		});

		const waitingForInput = async () =>
			(await asUser.query(api.threads.subtreeSummaryForThread, { threadId })).waitingForInput;

		expect(await waitingForInput()).toBe(true);
		await asUser.mutation(api.threads.snooze, { threadId, wakeAt: Date.now() + 60_000 });
		await expect(asUser.mutation(api.threads.settle, { threadId })).rejects.toThrow('active work');
		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });
		expect(await waitingForInput()).toBe(false);
		await asUser.mutation(api.threads.settle, { threadId });

		expect((await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.archivedAt).toBeTypeOf(
			'number'
		);
	});

	it('rejects state changes from another account', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t, 'user_alice');

		await expect(
			t.withIdentity({ subject: 'user_bob' }).mutation(api.threads.settle, { threadId })
		).rejects.toThrow();
	});
});
