import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import {
	changeThreadActivity,
	registerChildThread,
	subtreeSummary
} from '@convex/lib/threadHierarchy';
import { initConvexTest, seedOwnedThread } from '@convex/test.setup';
import { setRunAndThreadStatus } from '@convex/lib/threadRunStatus';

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
