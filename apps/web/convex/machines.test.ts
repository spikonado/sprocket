import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { MACHINE_ONLINE_THRESHOLD_MS } from '@convex/lib/machineRuns';
import { initConvexTest, insertQueuedRun, seedOwnedThread, tickPastLastCommit } from './test.setup';

const machine = {
	machineId: 'machine-a',
	friendlyName: 'Workshop',
	platform: 'linux',
	platformVersion: '6.12.1',
	architecture: 'x86_64',
	hostname: 'workbench',
	appVersion: '0.3.2'
};

afterEach(() => vi.useRealTimers());

describe('machines', () => {
	it('returns a retry delay without changing the live process or its runs', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'process-a' });

		const run = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'busy-run',
			executionSecret: 'run-secret',
			prompt: 'Run locally',
			machineId: machine.machineId
		});

		const original = await t.run((ctx) => ctx.db.query('machines').unique());
		const args = { ...machine, processId: 'process-b' };

		vi.advanceTimersByTime(30_000);
		expect(await asUser.mutation(api.machines.registerProcess, args)).toEqual({
			status: 'busy',
			retryAfterMs: MACHINE_ONLINE_THRESHOLD_MS - 30_000 + 1
		});
		expect(await t.run((ctx) => ctx.db.query('machines').unique())).toEqual(original);
		expect(await t.run((ctx) => ctx.db.get('runs', run.runId))).toMatchObject({ status: 'queued' });

		tickPastLastCommit();
		await asUser.mutation(api.machines.heartbeatProcess, {
			machineId: machine.machineId,
			processId: 'process-a'
		});
		vi.advanceTimersByTime(MACHINE_ONLINE_THRESHOLD_MS);
		expect(await asUser.mutation(api.machines.registerProcess, args)).toEqual({
			status: 'busy',
			retryAfterMs: 1
		});
		vi.advanceTimersByTime(1);
		expect(await asUser.mutation(api.machines.registerProcess, args)).toEqual({
			status: 'registered',
			machineId: machine.machineId,
			userId: 'user_alice'
		});
		expect(await t.run((ctx) => ctx.db.get('runs', run.runId))).toMatchObject({ status: 'failed' });
		expect(await t.run((ctx) => ctx.db.query('machines').unique())).toMatchObject({
			_id: original?._id,
			processId: 'process-b',
			runIds: []
		});

		for (const mutation of [api.machines.heartbeatProcess, api.machines.endProcess]) {
			await expect(
				asUser.mutation(mutation, { machineId: machine.machineId, processId: 'process-a' })
			).rejects.toMatchObject({ data: { code: 'MACHINE_NOT_ACTIVE' } });
		}

		await expect(
			asUser.mutation(api.machines.heartbeatProcess, {
				machineId: machine.machineId,
				processId: 'process-b'
			})
		).resolves.toBeNull();
	});

	it('keeps registration retries from the same process idempotent', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const args = { ...machine, processId: 'process-a' };
		const registered = await asUser.mutation(api.machines.registerProcess, args);

		const run = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'retry-run',
			executionSecret: 'run-secret',
			prompt: 'Run locally',
			machineId: machine.machineId
		});

		expect(await asUser.mutation(api.machines.registerProcess, args)).toEqual(registered);
		expect(await t.run((ctx) => ctx.db.get('runs', run.runId))).toMatchObject({ status: 'queued' });
		expect(await t.run((ctx) => ctx.db.query('machines').unique())).toMatchObject({
			runIds: [run.runId]
		});
	});
});
