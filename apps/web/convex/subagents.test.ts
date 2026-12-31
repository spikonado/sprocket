import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FunctionArgs } from 'convex/server';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import type { AgentQuestionDetail } from '@convex/lib/agentQuestions';
import {
	abandonRun,
	type ConvexTestInstance,
	createQueuedRun,
	initConvexTest,
	insertQueuedRun,
	seedOwnedThread,
	toolTranscriptAssignment,
	startRun
} from './test.setup';

const machine = {
	machineId: 'machine-a',
	friendlyName: 'Workshop',
	platform: 'linux',
	platformVersion: '6.12.1',
	architecture: 'x86_64',
	hostname: 'workbench',
	appVersion: '0.3.2'
};

type CallerRun = {
	asUser: ReturnType<ConvexTestInstance['withIdentity']>;
	threadId: Id<'threadRecords'>;
	runId: Id<'runs'>;
	claimId: string;
	executionSecret: string;
};

async function registerActiveMachine(asUser: CallerRun['asUser']) {
	await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'machine-process' });
}

async function startCallerRun(t: ConvexTestInstance, subject = 'user_alice'): Promise<CallerRun> {
	const asUser = t.withIdentity({ subject });
	const { threadId } = await seedOwnedThread(t, subject);

	const caller = {
		asUser,
		threadId,
		claimId: 'caller-claim',
		executionSecret: `caller-secret-${Math.random()}`
	};

	await registerActiveMachine(asUser);

	const created = await createQueuedRun(
		t,
		asUser,
		threadId,
		`caller-submission-${Math.random()}`,
		caller.executionSecret,
		'Root task'
	);

	await t.run(async (ctx) => {
		await ctx.db.patch('runs', created.runId, { machineId: machine.machineId });
	});

	await startRun(t, {
		runId: created.runId,
		claimId: caller.claimId,
		executionSecret: caller.executionSecret
	});

	return { ...caller, runId: created.runId };
}

type CreateOrSendArgs = FunctionArgs<typeof api.subagents.createOrSend>;

function createArgs(
	caller: Pick<CallerRun, 'runId' | 'claimId' | 'executionSecret'>,
	overrides: Partial<CreateOrSendArgs> = {}
): CreateOrSendArgs {
	return {
		runId: caller.runId,
		claimId: caller.claimId,
		executionSecret: caller.executionSecret,
		submissionId: `child-submission-${Math.random()}`,
		childExecutionSecret: `child-secret-${Math.random()}`,
		prompt: 'Do the delegated thing',
		model: 'gpt-5.6-sol',
		reasoning: 'medium',
		fast: false,
		completionProvider: 'spikonado',
		...overrides
	};
}

async function claimChildRun(
	t: ConvexTestInstance,
	child: { runId: Id<'runs'>; threadId: Id<'threadRecords'> },
	childExecutionSecret: string,
	claimId = 'child-claim'
) {
	await startRun(t, { runId: child.runId, claimId, executionSecret: childExecutionSecret });

	return {
		runId: child.runId,
		threadId: child.threadId,
		claimId,
		executionSecret: childExecutionSecret
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe('subagents.control', () => {
	async function childWithPendingQuestion(
		t: ConvexTestInstance,
		timeoutMs: number | null = 60_000,
		detail?: AgentQuestionDetail
	) {
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: child.runId,
			claimId: childRun.claimId,
			...toolTranscriptAssignment(child.runId, childRun.claimId),
			kind: 'ask_question',
			payload: { question: 'placeholder', options: [{ id: 'a', label: 'A' }] },
			executionSecret: childRun.executionSecret
		});

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId: child.runId,
			claimId: childRun.claimId,
			question: 'Pick one?',
			options: [
				{ id: 'one', label: 'One' },
				{ id: 'two', label: 'Two' }
			],
			timeoutMs,
			detail,
			executionSecret: childRun.executionSecret
		});

		return { caller, child, childRun, questionId: question.questionId };
	}

	it('clears ancestor activity when the last question of a completed child times out', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const { caller, child, childRun, questionId } = await childWithPendingQuestion(t);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'completed',
			executionSecret: childRun.executionSecret
		});

		const summary = () =>
			caller.asUser.query(api.threads.subtreeSummaryForThread, { threadId: caller.threadId });

		expect(await summary()).toMatchObject({
			workingDescendantCount: 0,
			descendantsActive: true
		});
		const question = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
		vi.setSystemTime(question!.timeoutAt!);
		await t.mutation(internal.agentQuestions.timeout, { questionId });
		expect(await summary()).toMatchObject({
			descendantCount: 1,
			workingDescendantCount: 0,
			descendantsActive: false
		});
		await t.mutation(internal.agentQuestions.timeout, { questionId });
		expect((await summary()).descendantsActive).toBe(false);
	});

	it('stopping an old child run leaves replacement descendants running', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			executionSecret: childArgs.childExecutionSecret,
			status: 'completed'
		});
		const replacementArgs = createArgs(caller, { threadId: child.threadId });
		const replacement = await t.mutation(api.subagents.createOrSend, replacementArgs);

		const replacementRun = await claimChildRun(
			t,
			replacement,
			replacementArgs.childExecutionSecret
		);

		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(replacementRun));
		expect(
			await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId })
		).toBe(false);

		for (const run of [replacement, grandchild]) {
			expect(
				(await t.run((ctx) => ctx.db.get('runs', run.runId)))?.cancellationRequestedAt
			).toBeUndefined();
		}
	});

	it('stopping an abandoned child also stops its recovery descendants', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);
		await abandonRun(t, child.runId);

		const recovery = await insertQueuedRun(t, caller.asUser, {
			threadId: child.threadId,
			submissionId: 'recovery-stopped-tree',
			executionSecret: 'recovery-secret',
			prompt: '',
			machineId: machine.machineId,
			continuationOfRunId: child.runId,
			automaticRecovery: true
		});

		const recoveryRun = await claimChildRun(t, recovery, 'recovery-secret');
		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(recoveryRun));
		expect(
			await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId })
		).toBe(true);

		for (const run of [recovery, grandchild]) {
			expect(
				(await t.run((ctx) => ctx.db.get('runs', run.runId)))?.cancellationRequestedAt
			).toBeDefined();
		}
	});
});

describe('subagents task deadline', () => {
	it('a task deadline also stops descendant work', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller, { timeoutMs: 30_000 });
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(childRun));
		await vi.advanceTimersByTimeAsync(30_001);
		await t.finishInProgressScheduledFunctions();
		expect((await t.run((ctx) => ctx.db.get('runs', child.runId)))?.status).toBe('cancelled');
		expect(
			(await t.run((ctx) => ctx.db.get('runs', grandchild.runId)))?.cancellationRequestedAt
		).toBeDefined();
	});

	it('carries the task deadline into automatic recovery', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const childArgs = createArgs(caller, { timeoutMs: 30_000 });
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);

		await abandonRun(t, child.runId);

		const recovery = await insertQueuedRun(t, caller.asUser, {
			threadId: child.threadId,
			submissionId: 'recovery-timed-child',
			executionSecret: 'recovery-secret',
			prompt: '',
			machineId: machine.machineId,
			continuationOfRunId: child.runId,
			automaticRecovery: true
		});

		await vi.advanceTimersByTimeAsync(30_001);
		expect((await t.run((ctx) => ctx.db.get('runs', recovery.runId)))?.status).toBe('cancelled');
	});
});
