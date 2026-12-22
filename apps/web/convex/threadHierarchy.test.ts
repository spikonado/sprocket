import { describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import {
	assertDescendantThreadAccess,
	changeThreadActivity,
	registerChildThread,
	subtreeSummary
} from '@convex/lib/threadHierarchy';
import { initConvexTest, seedOwnedThread } from '@convex/test.setup';
import { setRunAndThreadStatus } from '@convex/lib/threadRunStatus';
import { requestRunCancellation } from '@convex/runLifecycle';

type Backend = ReturnType<typeof initConvexTest>;

async function child(
	t: Backend,
	parentId: Id<'threadRecords'>,
	title: string,
	status: Doc<'threadRecords'>['status'] = 'completed'
) {
	return await t.run(async (ctx) => {
		const parent = (await ctx.db.get('threadRecords', parentId))!;

		const threadId = await ctx.db.insert('threadRecords', {
			userId: parent.userId,
			parentThreadId: parentId,
			repositoryKey: parent.repositoryKey,
			status,
			title,
			selectedModel: parent.selectedModel,
			reasoningEffort: parent.reasoningEffort,
			completionProvider: parent.completionProvider,
			fastMode: parent.fastMode,
			lastMessageAt: parent.lastMessageAt
		});

		await registerChildThread(ctx, (await ctx.db.get('threadRecords', threadId))!);

		return threadId;
	});
}

async function summary(t: Backend, threadId: Id<'threadRecords'>) {
	return await t.run(async (ctx) => {
		return await subtreeSummary(ctx.db, (await ctx.db.get('threadRecords', threadId))!);
	});
}

async function inbox(t: Backend, threadId: Id<'threadRecords'>) {
	return (await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.inbox;
}

describe('thread hierarchy', () => {
	it('maintains complete wide-tree counts and moves roots unsettled by any-depth activity to the top', async () => {
		const t = initConvexTest();
		const { threadId, asUser, repositoryKey } = await seedOwnedThread(t);
		const children = [];

		for (let i = 0; i < 70; i += 1) children.push(await child(t, threadId, `child-${i}`));
		const grandchild = await child(t, children[0], 'grandchild');
		expect(await summary(t, threadId)).toEqual({
			descendantCount: 71,
			workingDescendantCount: 0,
			anyActive: false,
			descendantsActive: false,
			waitingForInput: false
		});

		await t.run((ctx) => ctx.db.patch('threadRecords', threadId, { lastMessageAt: 0 }));
		await asUser.mutation(api.threads.settle, { threadId });
		await t.run((ctx) =>
			changeThreadActivity(ctx, grandchild, () =>
				ctx.db.insert('runs', {
					threadId: grandchild,
					userId: 'user_alice',
					submissionId: 'grandchild-start',
					status: 'queued',
					executionSecretHash: 'test-secret',
					selectedModel: 'gpt-5.6-sol',
					reasoningEffort: 'high',
					completionProvider: 'spikonado',
					fastMode: false
				})
			)
		);

		expect(await summary(t, threadId)).toEqual({
			descendantCount: 71,
			workingDescendantCount: 0,
			anyActive: true,
			descendantsActive: true,
			waitingForInput: false
		});
		expect(await summary(t, children[0])).toEqual({
			descendantCount: 1,
			workingDescendantCount: 0,
			anyActive: true,
			descendantsActive: true,
			waitingForInput: false
		});
		const after = await t.run((ctx) => ctx.db.get('threadRecords', threadId));
		expect(after?.archivedAt).toBeUndefined();
		expect(after?.inbox).toEqual({ state: 'unsettled' });
		expect(after?.lastMessageAt).toBeGreaterThan(0);
		await expect(asUser.mutation(api.threads.settle, { threadId })).rejects.toThrow(/active work/);

		const inbox = await asUser.query(api.inbox.list, {
			state: 'unsettled',
			repositoryKeys: [repositoryKey],
			paginationOpts: { cursor: null, numItems: 10 }
		});

		expect(inbox.page.map((thread) => thread._id)).toEqual([threadId]);
	});

	it('accounts for an active legacy parent when a new child initializes its missing hierarchy row', async () => {
		const t = initConvexTest();
		const root = await seedOwnedThread(t);
		const branch = await seedOwnedThread(t);
		await t.run(async (ctx) => {
			const run = (await ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', branch.threadId))
				.unique())!;

			await ctx.db.patch('threadRecords', branch.threadId, {
				parentThreadId: root.threadId,
				status: 'running'
			});
			await ctx.db.patch('runs', run._id, { status: 'running' });
			await ctx.db.insert('threadHierarchyStates', {
				threadId: root.threadId,
				descendantCount: 1,
				activeDescendantCount: 0,
				workingDescendantCount: 0,
				waitingDescendantCount: 0
			});
		});
		await child(t, branch.threadId, 'running-child', 'running');
		expect(await summary(t, root.threadId)).toMatchObject({
			descendantCount: 2,
			workingDescendantCount: 2,
			descendantsActive: true
		});
		expect(await summary(t, branch.threadId)).toMatchObject({
			descendantCount: 1,
			workingDescendantCount: 1,
			descendantsActive: false,
			anyActive: true
		});
		await t.run((ctx) => changeThreadActivity(ctx, branch.threadId, async () => {}));
		expect((await summary(t, root.threadId)).workingDescendantCount).toBe(2);
		expect(
			await t.run((ctx) =>
				ctx.db
					.query('threadHierarchyStates')
					.withIndex('by_threadId', (q) => q.eq('threadId', root.threadId))
					.unique()
			)
		).toMatchObject({ activeDescendantCount: 1 });
	});

	it.each(['request', 'finalize'] as const)(
		'updates ancestor activity when an older run with the last pending question is cancelled via %s',
		async (method) => {
			vi.useFakeTimers();

			try {
				const t = initConvexTest();
				const root = await seedOwnedThread(t);
				const leaf = await child(t, root.threadId, 'completed-child');

				const olderRunId = await t.run((ctx) =>
					changeThreadActivity(ctx, leaf, async () => {
						const record = (await ctx.db.get('threadRecords', leaf))!;

						const run = {
							threadId: leaf,
							userId: record.userId,
							submissionId: 'older-run',
							executionSecretHash: 'fixture',
							selectedModel: record.selectedModel,
							reasoningEffort: record.reasoningEffort,
							completionProvider: record.completionProvider,
							fastMode: record.fastMode
						};

						const runId = await ctx.db.insert('runs', { ...run, status: 'queued' });
						await ctx.db.insert('runExecutionStates', { runId, completionAttemptSeq: 0 });
						await ctx.db.insert('runs', {
							...run,
							submissionId: 'newer-run',
							status: 'completed'
						});

						const jobId = await ctx.db.insert('executorJobs', {
							threadId: leaf,
							runId,
							kind: 'ask_question',
							payload: { question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }] },
							status: 'completed',
							enqueuedAt: Date.now(),
							sequence: 0,
							toolInvocationId: 'question-invocation'
						});

						await ctx.db.insert('agentQuestions', {
							threadId: leaf,
							runId,
							jobId,
							question: 'Continue?',
							options: [{ id: 'yes', label: 'Yes' }],
							status: 'pending',
							sequence: 0
						});

						return runId;
					})
				);

				expect(await summary(t, root.threadId)).toMatchObject({
					workingDescendantCount: 0,
					descendantsActive: true
				});

				const cancel = () =>
					t.run(async (ctx) => {
						const run = (await ctx.db.get('runs', olderRunId))!;

						if (method === 'request') {
							await requestRunCancellation(ctx, run);
						} else {
							await setRunAndThreadStatus(ctx, run, 'cancelled');
						}
					});

				await cancel();
				expect(await summary(t, root.threadId)).toMatchObject({
					descendantCount: 1,
					workingDescendantCount: 0,
					descendantsActive: false
				});
				expect((await t.run((ctx) => ctx.db.get('threadRecords', leaf)))?.status).toBe('completed');
				await cancel();
				expect((await summary(t, root.threadId)).descendantsActive).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		}
	);

	it('allows strict same-user descendant access and rejects self, sibling, ancestor, and foreign targets', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		const first = await child(t, threadId, 'first');
		const sibling = await child(t, threadId, 'sibling');
		const grandchild = await child(t, first, 'grandchild');
		const foreign = await seedOwnedThread(t, 'user_bob');

		const access = (caller: Id<'threadRecords'>, target: Id<'threadRecords'>) =>
			t.run((ctx) =>
				assertDescendantThreadAccess(ctx.db, { threadId: caller, userId: 'user_alice' }, target)
			);

		expect((await access(threadId, grandchild))._id).toBe(grandchild);
		expect((await access(first, grandchild))._id).toBe(grandchild);

		for (const target of [first, sibling, threadId, foreign.threadId]) {
			await expect(access(first, target)).rejects.toThrow('Thread not found.');
		}
	});

	it('paginates direct children with equal activity independently of total-descendant counts', async () => {
		const t = initConvexTest();
		const { threadId, asUser } = await seedOwnedThread(t);
		const children = [];

		for (let i = 0; i < 7; i += 1) children.push(await child(t, threadId, `child-${i}`));
		await child(t, children[0], 'nested');
		const seen = [];
		let cursor: string | null = null;

		for (;;) {
			const page: FunctionReturnType<typeof api.threads.listChildren> = await asUser.query(
				api.threads.listChildren,
				{
					threadId,
					paginationOpts: { cursor, numItems: 2 }
				}
			);

			seen.push(...page.page.map((thread) => thread._id));

			if (page.isDone) break;
			cursor = page.continueCursor;
		}

		expect(seen).toHaveLength(7);
		expect(new Set(seen)).toEqual(new Set(children));
		expect(await summary(t, threadId)).toEqual({
			descendantCount: 8,
			workingDescendantCount: 0,
			anyActive: false,
			descendantsActive: false,
			waitingForInput: false
		});
		await expect(asUser.mutation(api.threads.settle, { threadId: children[0] })).rejects.toThrow(
			/root/
		);
		await expect(asUser.mutation(api.threads.unsettle, { threadId: children[0] })).rejects.toThrow(
			/root/
		);
	});

	it('moves a working root to unsettled while any thread in its tree waits on the user', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		const subagent = await child(t, threadId, 'subagent', 'running');

		const runIds = await t.run(async (ctx) => {
			const rootRun = await ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
				.first();

			await setRunAndThreadStatus(ctx, rootRun!, 'running');
			const thread = (await ctx.db.get('threadRecords', subagent))!;

			const subagentRun = await changeThreadActivity(ctx, subagent, () =>
				ctx.db.insert('runs', {
					threadId: subagent,
					userId: thread.userId,
					submissionId: 'subagent-run',
					status: 'running',
					executionSecretHash: 'fixture',
					selectedModel: thread.selectedModel,
					reasoningEffort: thread.reasoningEffort,
					completionProvider: thread.completionProvider,
					fastMode: thread.fastMode
				})
			);

			return { [threadId]: rootRun!._id, [subagent]: subagentRun };
		});

		const ask = (asker: Id<'threadRecords'>) =>
			t.run((ctx) =>
				changeThreadActivity(ctx, asker, async () => {
					const question = { threadId: asker, runId: runIds[asker], sequence: 0 };

					const jobId = await ctx.db.insert('executorJobs', {
						...question,
						kind: 'ask_question',
						payload: { question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }] },
						status: 'completed',
						enqueuedAt: Date.now(),
						toolInvocationId: `question-${asker}`
					});

					return await ctx.db.insert('agentQuestions', {
						...question,
						jobId,
						question: 'Continue?',
						options: [{ id: 'yes', label: 'Yes' }],
						status: 'pending'
					});
				})
			);

		const answer = (asker: Id<'threadRecords'>, questionId: Id<'agentQuestions'>) =>
			t.run((ctx) =>
				changeThreadActivity(ctx, asker, () =>
					ctx.db.patch('agentQuestions', questionId, { status: 'answered' })
				)
			);

		expect(await inbox(t, threadId)).toEqual({ state: 'working' });

		for (const asker of [subagent, threadId]) {
			const questionId = await ask(asker);
			expect(await inbox(t, threadId)).toEqual({ state: 'unsettled' });
			await answer(asker, questionId);
			expect(await inbox(t, threadId)).toEqual({ state: 'working' });
		}

		await t.mutation(internal.payments.insertPurchase, {
			userId: 'user_alice',
			threadId: subagent,
			runId: runIds[subagent],
			attemptId: 'attempt',
			authorizationId: 'authorization',
			merchant: 'sparkfun.com',
			amount: 7048,
			currency: 'usd',
			status: 'awaiting_approval',
			approvalUrl: 'https://agentcard.example/approve'
		});
		expect(await inbox(t, threadId)).toEqual({ state: 'unsettled' });
		await t.mutation(internal.payments.updatePurchase, {
			authorizationId: 'authorization',
			status: 'approved'
		});
		expect(await inbox(t, threadId)).toEqual({ state: 'working' });
	});

	it('distinguishes parent work from descendant work in expansion badges', async () => {
		const t = initConvexTest();
		const { threadId, asUser } = await seedOwnedThread(t);
		await child(t, threadId, 'idle-child');
		await t.run(async (ctx) => {
			const run = await ctx.db
				.query('runs')
				.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
				.first();

			await setRunAndThreadStatus(ctx, run!, 'running');
		});
		expect(await asUser.query(api.threads.subtreeSummaryForThread, { threadId })).toEqual({
			descendantCount: 1,
			workingDescendantCount: 0,
			anyActive: true,
			descendantsActive: false,
			waitingForInput: false
		});
	});

	it('counts only running descendants at every depth and propagates active-to-active transitions idempotently', async () => {
		const t = initConvexTest();
		const { threadId, asUser } = await seedOwnedThread(t);
		const queued = await child(t, threadId, 'queued', 'queued');
		await child(t, threadId, 'completed');
		await child(t, threadId, 'failed', 'failed');
		await child(t, threadId, 'cancelled', 'cancelled');
		const running = await child(t, queued, 'running', 'running');

		const runIds = await t.run(async (ctx) => {
			const ids = [];

			for (const id of [queued, running]) {
				const thread = (await ctx.db.get('threadRecords', id))!;
				ids.push(
					await changeThreadActivity(ctx, id, () =>
						ctx.db.insert('runs', {
							threadId: id,
							userId: thread.userId,
							submissionId: `fixture-${id}`,
							status: thread.status,
							executionSecretHash: 'fixture',
							selectedModel: thread.selectedModel,
							reasoningEffort: thread.reasoningEffort,
							completionProvider: thread.completionProvider,
							fastMode: thread.fastMode
						})
					)
				);
			}

			await changeThreadActivity(ctx, threadId, () =>
				ctx.db.patch('threadRecords', threadId, { status: 'failed' })
			);

			return ids;
		});

		expect(await asUser.query(api.threads.subtreeSummaryForThread, { threadId })).toEqual({
			descendantCount: 5,
			workingDescendantCount: 1,
			anyActive: true,
			descendantsActive: true,
			waitingForInput: false
		});
		expect((await summary(t, queued)).workingDescendantCount).toBe(1);
		expect((await summary(t, running)).workingDescendantCount).toBe(0);
		expect(await inbox(t, threadId)).toEqual({ state: 'working' });

		const transition = (runId: Id<'runs'>, status: Doc<'runs'>['status']) =>
			t.run(async (ctx) => {
				await setRunAndThreadStatus(ctx, (await ctx.db.get('runs', runId))!, status);
			});

		await transition(runIds[0], 'running');
		expect((await summary(t, threadId)).workingDescendantCount).toBe(2);
		expect(
			await t.run((ctx) =>
				ctx.db
					.query('threadHierarchyStates')
					.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
					.unique()
			)
		).toMatchObject({ activeDescendantCount: 2 });

		await transition(runIds[1], 'failed');
		expect((await summary(t, threadId)).workingDescendantCount).toBe(1);
		expect(await summary(t, queued)).toMatchObject({
			descendantCount: 1,
			workingDescendantCount: 0,
			anyActive: true,
			descendantsActive: false
		});

		await transition(runIds[0], 'cancelled');
		expect(await summary(t, threadId)).toEqual({
			descendantCount: 5,
			workingDescendantCount: 0,
			anyActive: false,
			descendantsActive: false,
			waitingForInput: false
		});
		expect(await inbox(t, threadId)).toEqual({ state: 'unsettled' });

		await asUser.mutation(api.threads.settle, { threadId });

		const rootRun = await t.run(async (ctx) => {
			const runId = await changeThreadActivity(ctx, threadId, () =>
				ctx.db.insert('runs', {
					threadId,
					userId: 'user_alice',
					submissionId: 'root-run',
					status: 'queued',
					executionSecretHash: 'fixture',
					selectedModel: 'gpt-5.6-sol',
					reasoningEffort: 'high',
					completionProvider: 'spikonado',
					fastMode: false
				})
			);

			await setRunAndThreadStatus(ctx, (await ctx.db.get('runs', runId))!, 'running');

			return runId;
		});

		const working = await t.run((ctx) => ctx.db.get('threadRecords', threadId));
		expect(working?.inbox).toEqual({ state: 'working' });
		expect(working?.archivedAt).toBeUndefined();
		await transition(rootRun, 'completed');
		expect(await inbox(t, threadId)).toEqual({ state: 'unsettled' });

		const beforeTerminalTransition = await t.run((ctx) =>
			ctx.db.query('threadHierarchyStates').collect()
		);

		await transition(runIds[1], 'completed');
		expect((await summary(t, threadId)).workingDescendantCount).toBe(0);
		expect((await summary(t, queued)).workingDescendantCount).toBe(0);
		expect(await t.run((ctx) => ctx.db.query('threadHierarchyStates').collect())).toEqual(
			beforeTerminalTransition
		);

		const states = await t.run((ctx) => ctx.db.query('threadHierarchyStates').collect());
		await t.run(async (ctx) => {
			for (const id of [threadId, queued, running]) {
				await changeThreadActivity(ctx, id, async () => {});
				await changeThreadActivity(ctx, id, async () => {});
			}
		});
		await expect(
			t.run((ctx) =>
				changeThreadActivity(ctx, threadId, () =>
					changeThreadActivity(ctx, threadId, async () => {})
				)
			)
		).rejects.toThrow('Thread activity changes must not nest.');
		expect(await t.run((ctx) => ctx.db.query('threadHierarchyStates').collect())).toEqual(states);
	});
});
