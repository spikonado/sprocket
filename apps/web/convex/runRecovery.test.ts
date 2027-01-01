import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { RUN_CLAIM_LEASE_DURATION_MS } from '@convex/lib/runLease';
import {
	abandonRun,
	initConvexTest,
	insertQueuedRun,
	readTranscriptRange,
	seedOwnedThread,
	settledFields,
	tickPastLastCommit,
	startRun
} from './test.setup';

afterEach(() => vi.useRealTimers());

async function setup({ start = true } = {}) {
	const t = initConvexTest();
	const { asUser, threadId } = await seedOwnedThread(t);
	const machineId = 'recovery-machine';
	await asUser.mutation(api.machines.registerProcess, {
		machineId,
		processId: 'machine-process',
		friendlyName: 'Workstation',
		platform: 'linux',
		platformVersion: 'test',
		architecture: 'x86_64',
		hostname: 'workstation',
		appVersion: 'test'
	});
	const submissionId = 'interrupted-submission';

	const { runId } = await insertQueuedRun(t, asUser, {
		threadId,
		submissionId,
		executionSecret: 'run-secret',
		prompt: 'Build it',
		machineId
	});

	if (start) {
		await startRun(t, { runId, executionSecret: 'run-secret', claimId: 'interrupted-agent' });
	}

	const queryArgs = { submissionId, machineId };

	const recoveryArgs = {
		threadId,
		submissionId: 'recovery-next',
		executionSecret: 'next-secret',
		prompt: '',
		machineId,
		continuationOfRunId: runId,
		automaticRecovery: true
	};

	const abandon = () => abandonRun(t, runId);

	const shutDownMachine = () =>
		asUser.mutation(api.machines.endProcess, { machineId, processId: 'machine-process' });

	const registerNewProcess = async () =>
		asUser.mutation(api.machines.registerProcess, {
			machineId,
			processId: 'new-process',
			friendlyName: 'Workstation',
			platform: 'linux',
			platformVersion: 'test',
			architecture: 'x86_64',
			hostname: 'workstation',
			appVersion: 'test'
		});

	return {
		t,
		asUser,
		threadId,
		runId,
		queryArgs,
		recoveryArgs,
		abandon,
		shutDownMachine,
		registerNewProcess
	};
}

describe('automatic run recovery', () => {
	it('hands recovery ownership to a manual continuation on another machine', async () => {
		const { t, asUser, threadId, runId, queryArgs, recoveryArgs, abandon } = await setup();
		await abandon();
		const machineId = 'second-machine';
		await asUser.mutation(api.machines.registerProcess, {
			machineId,
			processId: 'second-machine-process',
			friendlyName: 'Second workstation',
			platform: 'linux',
			platformVersion: 'test',
			architecture: 'x86_64',
			hostname: 'second-workstation',
			appVersion: 'test'
		});
		const submissionId = 'manual-continuation-on-second-machine';

		const continuation = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId,
			executionSecret: 'manual-secret',
			prompt: '',
			machineId,
			continuationOfRunId: runId
		});

		expect(continuation.created).toBe(true);
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow();

		await abandonRun(t, continuation.runId);
		expect(await asUser.query(api.runRecovery.state, { submissionId, machineId })).toEqual({
			state: 'recover',
			runId: continuation.runId,
			threadId
		});
		expect(await asUser.query(api.runRecovery.state, { ...queryArgs, submissionId })).toEqual({
			state: 'discard'
		});
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow(
			'Only the latest run can continue.'
		);

		const recovered = await insertQueuedRun(t, asUser, {
			...recoveryArgs,
			submissionId: 'recovery-second-machine',
			machineId,
			continuationOfRunId: continuation.runId
		});

		expect(recovered.created).toBe(true);
	});

	it('recovers a lease-expired run once without replaying the prompt', async () => {
		vi.useFakeTimers();
		const { t, asUser, threadId, runId, queryArgs, recoveryArgs } = await setup({ start: false });
		tickPastLastCommit();
		await startRun(t, { runId, executionSecret: 'run-secret', claimId: 'stalled-agent' });
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'pending' });
		await vi.advanceTimersByTimeAsync(RUN_CLAIM_LEASE_DURATION_MS);
		await t.finishInProgressScheduledFunctions();
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({
			state: 'recover',
			runId,
			threadId
		});
		await asUser.mutation(api.machines.registerProcess, {
			machineId: queryArgs.machineId,
			processId: 'new-process',
			friendlyName: 'Workstation',
			platform: 'linux',
			platformVersion: 'test',
			architecture: 'x86_64',
			hostname: 'workstation',
			appVersion: 'test'
		});
		const continuation = await insertQueuedRun(t, asUser, recoveryArgs);
		expect(
			(await t.run((ctx) => ctx.db.get('runs', continuation.runId)))?.pendingPrompt
		).toBeUndefined();
		expect(await insertQueuedRun(t, asUser, recoveryArgs)).toMatchObject({
			created: false,
			runId: continuation.runId
		});
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		expect(
			await asUser.query(api.runRecovery.state, {
				...queryArgs,
				submissionId: recoveryArgs.submissionId,
				continuationOfRunId: runId
			})
		).toEqual({ state: 'pending' });
		const parts = await readTranscriptRange(asUser, threadId, 0, 2);
		expect(parts.parts).toHaveLength(1);
		expect(parts.parts[0]?.runId).toBe(runId);
	});

	it('reconciles a crash before the recovery submission commits', async () => {
		const { asUser, runId, queryArgs, recoveryArgs, abandon } = await setup();
		await abandon();
		expect(
			await asUser.query(api.runRecovery.state, {
				...queryArgs,
				submissionId: recoveryArgs.submissionId,
				continuationOfRunId: runId
			})
		).toEqual({ state: 'missing' });
		expect(
			await asUser.query(api.runRecovery.state, {
				...queryArgs,
				submissionId: 'never-submitted'
			})
		).toEqual({ state: 'discard' });
	});

	it('honors cancellation, archives, and machine/user ownership', async () => {
		const { t, asUser, threadId, runId, queryArgs, recoveryArgs, abandon } = await setup();
		await abandon();
		expect(
			await asUser.query(api.runRecovery.state, {
				...queryArgs,
				machineId: 'other-machine'
			})
		).toEqual({ state: 'discard' });
		expect(
			await t.withIdentity({ subject: 'other-user' }).query(api.runRecovery.state, {
				...queryArgs,
				submissionId: 'missing',
				continuationOfRunId: runId
			})
		).toEqual({ state: 'discard' });
		await t.run((ctx) => ctx.db.patch('threadRecords', threadId, settledFields(Date.now())));
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow(
			'This run cannot recover automatically.'
		);
		await t.run((ctx) =>
			ctx.db.patch('threadRecords', threadId, {
				archivedAt: undefined,
				inbox: { state: 'unsettled' }
			})
		);
		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow(
			'This run cannot recover automatically.'
		);
	});

	it('does not reopen an archived root through recovery of a subagent', async () => {
		const { t, asUser, threadId, queryArgs, recoveryArgs, abandon } = await setup();
		const root = await seedOwnedThread(t);
		await abandon();

		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, { parentThreadId: root.threadId });
			await ctx.db.patch('threadRecords', root.threadId, settledFields(Date.now()));
		});
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow(
			'This run cannot recover automatically.'
		);
	});

	it('rejects a recovery if a user starts newer work after the eligibility check', async () => {
		const { t, asUser, threadId, runId, queryArgs, recoveryArgs, abandon } = await setup();
		await abandon();
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toMatchObject({
			state: 'recover'
		});

		const newer = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'user-follow-up',
			executionSecret: 'user-secret',
			prompt: 'Do this instead'
		});

		expect(newer.runId).not.toBe(runId);
		expect(await asUser.query(api.runRecovery.state, queryArgs)).toEqual({ state: 'discard' });
		await expect(insertQueuedRun(t, asUser, recoveryArgs)).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);
	});
});
