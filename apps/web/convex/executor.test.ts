import { describe, expect, it } from 'vitest';
import { getRunWithExecution, patchRunExecution } from '@convex/lib/runExecution';
import { commandToolDisplayInput } from '@convex/lib/transcriptWrites';
import { api } from '@convex/_generated/api';
import {
	createQueuedRun,
	initConvexTest,
	seedOwnedThread,
	toolTranscriptAssignment,
	type ConvexTestInstance
} from './test.setup';

describe('command display inputs', () => {
	it.each(['', 'a'])('keeps bounded labels at whole code points after prefix "%s"', (prefix) => {
		const input = commandToolDisplayInput('exec_cmd', {
			cmd: `${prefix}${'😀'.repeat(10_000)}`,
			workdir: '/repo',
			chars: 'x'.repeat(500_000),
			yieldTimeMs: 0
		});

		expect(input).toEqual({
			cmd: `${prefix}${'😀'.repeat(prefix ? 4095 : 4096)}…`,
			workdir: '/repo'
		});
		expect(commandToolDisplayInput('poll_cmd', { sessionId: 'x'.repeat(500_000) })).toEqual({});
		const sessionIds = Array.from({ length: 100 }, (_, index) => String(index));
		expect(
			commandToolDisplayInput('poll_cmd', { sessionIds: ['x'.repeat(500_000), ...sessionIds] })
		).toEqual({ sessionIds: sessionIds.slice(0, 63) });
	});
});

async function seedRunWithJob(
	t: ConvexTestInstance,
	options: {
		executionSecret: string;
		runStatus?: 'queued' | 'running' | 'failed' | 'completed';
		jobStatus?: 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';
		activeJobMatches?: boolean;
		claimId?: string;
		claimExpiresAt?: number;
	}
) {
	const executionSecret = options.executionSecret;
	const claimId = options.claimId ?? `claim-${Math.random()}`;
	const { asUser, threadId, subject } = await seedOwnedThread(t);

	const created = await createQueuedRun(
		t,
		asUser,
		threadId,
		`sub-job-${Math.random()}`,
		executionSecret,
		'Use a tool'
	);

	const jobId = await t.run(async (ctx) => {
		const section = toolTranscriptAssignment(created.runId, claimId);

		const jobId = await ctx.db.insert('executorJobs', {
			threadId,
			runId: created.runId,
			kind: 'exec_cmd',
			payload: { cmd: 'echo hi' },
			hidden: false,
			status: options.jobStatus ?? 'claimed',
			enqueuedAt: Date.now(),
			claimedAt: Date.now(),
			sequence: 0,
			...section
		});

		const otherJobId = await ctx.db.insert('executorJobs', {
			threadId,
			runId: created.runId,
			kind: 'exec_command',
			payload: { cmd: 'echo other' },
			hidden: false,
			status: 'pending',
			enqueuedAt: Date.now(),
			sequence: 1,
			...toolTranscriptAssignment(created.runId, claimId, 2)
		});

		await ctx.db.patch('runs', created.runId, {
			status: options.runStatus ?? 'running'
		});
		await patchRunExecution(ctx, created.runId, {
			claimId,
			claimExpiresAt: options.claimExpiresAt ?? Date.now() + 60_000,
			activeJobId: options.activeJobMatches === false ? otherJobId : jobId
		});

		return jobId;
	});

	return { asUser, subject, runId: created.runId, jobId, claimId, executionSecret };
}

const commandResult = {
	output: 'hi',
	exitCode: 0,
	success: true,
	running: false,
	timedOut: false,
	completeLogPath: '/transcripts/command/output.log',
	eventsPath: '/transcripts/command/events.jsonl'
};

describe('executor', () => {
	it('records a tool that finishes while the run is cancelling', async () => {
		const t = initConvexTest();

		const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
			executionSecret: 'executor-cancelling-secret'
		});

		await t.run((ctx) => ctx.db.patch('runs', runId, { cancellationRequestedAt: Date.now() }));

		await expect(
			asUser.mutation(api.executor.complete, {
				jobId,
				result: commandResult,
				runId,
				claimId,
				executionSecret
			})
		).resolves.toBe(true);
		expect(await t.run(async (ctx) => (await ctx.db.get('executorJobs', jobId))?.status)).toBe(
			'completed'
		);
	});

	it('rejects tool completion and failure after the claim lease expires', async () => {
		const t = initConvexTest();

		const completeCase = await seedRunWithJob(t, {
			executionSecret: 'executor-expired-complete-secret',
			claimExpiresAt: Date.now() - 1
		});

		await expect(
			completeCase.asUser.mutation(api.executor.complete, {
				jobId: completeCase.jobId,
				result: commandResult,
				runId: completeCase.runId,
				claimId: completeCase.claimId,
				executionSecret: completeCase.executionSecret
			})
		).resolves.toBe(false);
		expect(
			await t.run(async (ctx) => ({
				jobStatus: (await ctx.db.get('executorJobs', completeCase.jobId))?.status,
				activeJobId: (await getRunWithExecution(ctx.db, completeCase.runId))?.activeJobId
			}))
		).toEqual({ jobStatus: 'claimed', activeJobId: completeCase.jobId });

		const failCase = await seedRunWithJob(t, {
			executionSecret: 'executor-expired-fail-secret',
			claimExpiresAt: Date.now() - 1
		});

		await expect(
			failCase.asUser.mutation(api.executor.fail, {
				jobId: failCase.jobId,
				error: 'late tool failure',
				runId: failCase.runId,
				claimId: failCase.claimId,
				executionSecret: failCase.executionSecret
			})
		).resolves.toBe(false);
		expect(
			await t.run(async (ctx) => ({
				jobStatus: (await ctx.db.get('executorJobs', failCase.jobId))?.status,
				activeJobId: (await getRunWithExecution(ctx.db, failCase.runId))?.activeJobId
			}))
		).toEqual({ jobStatus: 'claimed', activeJobId: failCase.jobId });
	});
});
