import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import { appendTranscriptPart } from '@convex/lib/transcriptParts';
import { verifyGatewayToken } from '@convex/lib/gatewayToken';
import {
	initConvexTest,
	knownProviders,
	seedTiers,
	startRun,
	type ConvexTestInstance
} from './test.setup';

const gatewaySecret = 'test-title-secret';

async function createRun(
	t: ConvexTestInstance,
	submissionId: string,
	threadId?: Id<'threadRecords'>
) {
	const executionSecret = `secret-${submissionId}`;

	const run = await t.mutation(internal.agentRuntime.insertGatewayRun, {
		userId: 'alice',
		submissionId,
		...(threadId ? { threadId } : { repositoryKey: 'alpha' }),
		prompt: submissionId === 'first' ? 'Build a robot' : 'Add obstacle avoidance',
		fileIds: [],
		selectedModel: 'gpt-6.1-sol',
		completionProvider: 'chatgpt',
		reasoningEffort: 'high',
		fastMode: true,
		executionSecret
	});

	await startRun(t, { runId: run.runId, claimId: `claim-${submissionId}`, executionSecret });

	return run;
}

async function finishRun(t: ConvexTestInstance, runId: Id<'runs'>) {
	await t.run(async (ctx) => {
		await ctx.db.patch('runs', runId, { status: 'completed' });

		const state = await ctx.db
			.query('runExecutionStates')
			.withIndex('by_runId', (query) => query.eq('runId', runId))
			.unique();

		await ctx.db.patch('runExecutionStates', state!._id, { terminalJobsReconciled: true });
	});
}

async function threadTitle(t: ConvexTestInstance, threadId: Id<'threadRecords'>) {
	return (await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.title;
}

describe('thread title requests', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubEnv('MODEL_GATEWAY_URL', 'https://gateway.example');
		vi.stubEnv('MODEL_GATEWAY_TOKEN_SECRET', gatewaySecret);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	it('grants an automatic title once, for the first prompt, with the title model', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		await alice.mutation(api.uiPreferences.setThreadTitleModel, {
			threadTitleModel: {
				model: 'claude-haiku-5-5',
				reasoningEffort: 'low',
				serviceTier: 'standard'
			}
		});
		const first = await createRun(t, 'first');

		const request = await alice.mutation(api.threadTitles.requestAutomatic, {
			runId: first.runId,
			knownProviders
		});

		expect(request).toMatchObject({
			model: 'claude-haiku-5-5',
			reasoningEffort: 'low',
			enabledProviders: expect.arrayContaining(['spikonado']),
			gatewayUrl: 'https://gateway.example'
		});
		expect(
			await alice.mutation(api.threadTitles.requestAutomatic, {
				runId: first.runId,
				knownProviders
			})
		).toBeNull();
		await t.mutation(api.threadTitles.apply, { ...grant(request!), title: '  Robot\n project ' });
		expect(await threadTitle(t, first.threadId)).toBe('Robot project');
		await finishRun(t, first.runId);
		const second = await createRun(t, 'second', first.threadId);
		expect(
			await alice.mutation(api.threadTitles.requestAutomatic, {
				runId: second.runId,
				knownProviders
			})
		).toBeNull();
	});

	it.each(['rename', 'regenerate', 'disable'] as const)(
		'drops an automatic title after an in-flight %s',
		async (choice) => {
			const t = initConvexTest();
			const alice = t.withIdentity({ subject: 'alice' });
			const first = await createRun(t, 'first');

			const request = await alice.mutation(api.threadTitles.requestAutomatic, {
				runId: first.runId,
				knownProviders
			});

			if (choice === 'rename') {
				await alice.mutation(api.threads.rename, { threadId: first.threadId, title: 'My title' });
			} else if (choice === 'regenerate') {
				await alice.mutation(api.threadTitles.requestRegeneration, {
					threadId: first.threadId,
					knownProviders
				});
			} else {
				await alice.mutation(api.uiPreferences.setAutomaticThreadTitles, { enabled: false });
			}

			await t.mutation(api.threadTitles.apply, { ...grant(request!), title: 'Generated title' });
			expect(await threadTitle(t, first.threadId)).toBe(
				choice === 'rename' ? 'My title' : 'Build a robot'
			);
		}
	);

	it('skips automatic titles when disabled but still regenerates', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		await alice.mutation(api.uiPreferences.setAutomaticThreadTitles, { enabled: false });
		const first = await createRun(t, 'first');
		expect(
			await alice.mutation(api.threadTitles.requestAutomatic, {
				runId: first.runId,
				knownProviders
			})
		).toBeNull();

		const request = await alice.mutation(api.threadTitles.requestRegeneration, {
			threadId: first.threadId,
			knownProviders
		});

		await t.mutation(api.threadTitles.apply, { ...grant(request), title: 'Robot navigation' });
		expect(await threadTitle(t, first.threadId)).toBe('Robot navigation');
	});

	it('requires ownership to request a title', async () => {
		const t = initConvexTest();
		const bob = t.withIdentity({ subject: 'bob' });
		const first = await createRun(t, 'first');
		await expect(
			bob.mutation(api.threadTitles.requestRegeneration, {
				threadId: first.threadId,
				knownProviders
			})
		).rejects.toThrow();
		await expect(
			bob.mutation(api.threadTitles.requestAutomatic, { runId: first.runId, knownProviders })
		).rejects.toThrow();
	});

	it('issues credentials only for a current grant', async () => {
		const t = initConvexTest();
		await seedTiers(t);
		const alice = t.withIdentity({ subject: 'alice' });
		const first = await createRun(t, 'first');

		const request = await alice.mutation(api.threadTitles.requestRegeneration, {
			threadId: first.threadId,
			knownProviders
		});

		const credential = await t.action(api.threadTitles.issueCredential, {
			...grant(request),
			provider: 'spikonado'
		});

		expect(
			'token' in credential && (await verifyGatewayToken(gatewaySecret, credential.token))
		).toMatchObject({ userId: 'alice' });
		await expect(
			t.action(api.threadTitles.issueCredential, {
				...grant(request),
				secret: 'wrong',
				provider: 'spikonado'
			})
		).rejects.toThrow('This title request expired.');
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
		await expect(
			t.mutation(api.threadTitles.apply, { ...grant(request), title: 'Late title' })
		).rejects.toThrow('This title request expired.');
		expect(await threadTitle(t, first.threadId)).toBe('Build a robot');
	});

	it('gives regeneration the visible conversation across pages', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		const first = await createRun(t, 'first');
		await t.run(async (ctx) => {
			await appendTranscriptPart(ctx, {
				threadId: first.threadId,
				sourceKey: 'hiddenPrompt:test:instructions',
				kind: 'prompt',
				runId: first.runId,
				prompt: { text: '# Workspace instructions', imageUploads: [], hidden: 'instructions' },
				work: { ranges: [] }
			});
			await appendTranscriptPart(ctx, {
				threadId: first.threadId,
				runId: first.runId,
				sourceKey: 'completion',
				kind: 'completion',
				completion: {
					items: [
						{ type: 'text', id: 'text', text: 'The robot uses two motors.' },
						{ type: 'reasoning', id: 'reasoning', text: 'Choosing motors' },
						{ type: 'tool-call', callId: 'call', name: 'exec_cmd', input: { cmd: 'secret' } }
					]
				},
				work: { ranges: [] }
			});

			for (let index = 0; index < 105; index++) {
				await appendTranscriptPart(ctx, {
					threadId: first.threadId,
					runId: first.runId,
					sourceKey: `tool-${index}`,
					kind: 'tool',
					tool: {
						toolInvocationId: `invocation-${index}`,
						callId: 'call',
						name: 'exec_cmd',
						output: 'Tool output',
						status: 'completed'
					},
					work: { ranges: [] }
				});
			}
		});
		await finishRun(t, first.runId);
		await createRun(t, 'second', first.threadId);

		const request = await alice.mutation(api.threadTitles.requestRegeneration, {
			threadId: first.threadId,
			knownProviders
		});

		expect(await t.action(api.threadTitles.conversation, grant(request))).toBe(
			'User:\nBuild a robot\n\nAssistant:\nThe robot uses two motors.\n\nAssistant reasoning:\nChoosing motors\n\nUser:\nAdd obstacle avoidance'
		);
	});
});

function grant(request: { requestId: Id<'threadTitleRequests'>; secret: string }) {
	return { requestId: request.requestId, secret: request.secret };
}
