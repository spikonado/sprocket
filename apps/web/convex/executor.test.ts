import { describe, expect, it } from 'vitest';
import type { Infer } from 'convex/values';
import { vPollQuestionResult } from '@convex/lib/validators';
import { getRunWithExecution, patchRunExecution } from '@convex/lib/runExecution';
import { commandToolDisplayInput } from '@convex/lib/transcriptWrites';
import { beginExecutorJob } from '@convex/lib/toolJobs';
import { toolSourceKey } from '@convex/lib/transcriptParts';
import { api, internal } from '@convex/_generated/api';
import {
	createQueuedRun,
	initConvexTest,
	readTranscriptRange,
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
	it.each([
		{
			scenario: 'integration search with partial discovery failures',
			kind: 'search_integrations',
			payload: { query: 'issues' },
			result: {
				results: [
					{
						integration: 'remote:work-tracker',
						name: 'Work tracker',
						status: 'connected',
						description: 'Track and search issues'
					},
					{
						integration: 'github',
						name: 'GitHub',
						status: 'connected',
						description: 'Use gh issue list'
					},
					{
						integration: 'remote:other-tracker',
						name: 'Other tracker',
						status: 'not_connected',
						description: 'Manage issues'
					}
				],
				unavailable: [
					{ integration: 'remote:offline', error: 'Connection closed' },
					{ error: 'Local MCP connectors: unavailable' }
				]
			}
		},
		{
			scenario: 'integration search without failures',
			kind: 'search_integrations',
			payload: { query: 'issues' },
			result: {
				results: [
					{
						integration: 'github',
						name: 'GitHub',
						status: 'connected',
						description: 'Use gh issue list'
					}
				]
			}
		},
		{
			scenario: 'integration search preference failure',
			kind: 'search_integrations',
			payload: { query: 'issues' },
			result: {
				results: [],
				unavailable: [{ error: 'Integration preferences unavailable' }]
			}
		},
		{
			scenario: 'released connector search',
			kind: 'search_connectors',
			payload: { query: 'issues', limit: 5 },
			result: {
				results: [
					{
						path: 'remote:work-tracker/search',
						connector: 'Work tracker',
						description: 'Search issues',
						policy: 'enabled'
					},
					{
						status: 'cli',
						connector: 'GitHub',
						connectorId: 'github',
						command: 'gh',
						description: 'Use gh issue list'
					},
					{
						status: 'not_connected',
						connector: 'Other tracker',
						connectorId: 'remote:other-tracker'
					}
				],
				unavailable: [{ connector: 'Offline', error: 'Connection closed' }]
			}
		},
		{
			scenario: 'released service search',
			kind: 'service_search',
			payload: { query: 'issues', limit: 5 },
			result: {
				results: [
					{ path: 'remote:work-tracker/search', connector: 'Work tracker', policy: 'ask' },
					{
						connector: 'Other tracker',
						connectorId: 'remote:other-tracker',
						status: 'not_connected'
					}
				],
				unavailable: [{ connector: 'Offline', error: 'Connection closed' }]
			}
		},
		{
			scenario: 'integration tool discovery with partial failures',
			kind: 'service_describe',
			payload: { integration: 'remote:work-tracker' },
			result: {
				paths: ['remote:work-tracker/search'],
				unavailable: [{ error: 'Local MCP connectors: unavailable' }]
			}
		},
		{
			scenario: 'schema discovery preference failure',
			kind: 'service_describe',
			payload: { integration: 'remote:work-tracker' },
			result: {
				paths: [],
				unavailable: [{ error: 'Integration preferences unavailable' }]
			}
		},
		{
			scenario: 'exact-path tool schema discovery',
			kind: 'service_tool_describe',
			payload: { path: 'remote:other-tracker/search' },
			result: {
				tools: [{
					path: 'remote:other-tracker/search',
					inputSchema: '{"type":"object"}',
					policy: 'ask'
				}]
			}
		},
		{
			scenario: 'released schema discovery',
			kind: 'service_describe',
			payload: { paths: ['remote:work-tracker/search', 'remote:work-tracker/missing'] },
			result: {
				tools: [
					{
						path: 'remote:work-tracker/search',
						description: 'Search issues',
						inputSchema:
							'{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}',
						outputSchema: '{"type":"array"}',
						annotations: { readOnlyHint: true },
						policy: 'enabled'
					}
				],
				missing: ['remote:work-tracker/missing']
			}
		}
	] as const)('persists $scenario results', async ({ kind, payload, result }) => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = `integration-search-${kind}`;
		const claimId = `claim-${kind}`;

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			`search-${kind}`,
			executionSecret,
			'Find integrations'
		);

		await asUser.mutation(api.agentRuntime.start, { runId, claimId, executionSecret });

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			runId,
			claimId,
			executionSecret,
			...toolTranscriptAssignment(runId, claimId),
			kind,
			payload
		});

		await expect(
			asUser.mutation(api.executor.complete, {
				runId,
				claimId,
				executionSecret,
				jobId,
				result
			})
		).resolves.toBe(true);
		await expect(
			asUser.query(api.executor.getJob, { runId, jobId, executionSecret })
		).resolves.toMatchObject({ status: 'completed', result });
		const parts = await readTranscriptRange(asUser, threadId, 0, 3);
		expect(parts.parts.find((part) => part.tool?.status === 'completed')?.tool?.output).toEqual(
			result
		);
	});

	it.each(['complete', 'fail'] as const)(
		'returns the persisted part from %s and settled retries',
		async (kind) => {
			const t = initConvexTest();

			const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
				executionSecret: `executor-parts-${kind}`
			});

			const jobArgs = { runId, jobId, executionSecret };
			const auth = { ...jobArgs, claimId };

			const finish = (returnParts: boolean) =>
				kind === 'complete'
					? asUser.mutation(api.executor.complete, { ...auth, result: commandResult, returnParts })
					: asUser.mutation(api.executor.fail, { ...auth, error: 'boom', returnParts });

			await expect(asUser.query(api.executor.getJob, jobArgs)).resolves.toEqual({
				jobId,
				status: 'claimed',
				part: null
			});

			const response = await finish(true);

			const parts = await t.run(async (ctx) => {
				const job = await ctx.db.get('executorJobs', jobId);

				if (!job) throw new Error('Executor job not found.');

				return ctx.db
					.query('threadTranscriptParts')
					.withIndex('by_threadId_and_sourceKey', (query) =>
						query
							.eq('threadId', job.threadId)
							.eq('sourceKey', toolSourceKey(job.toolInvocationId, 'finished'))
					)
					.collect();
			});

			expect(parts).toHaveLength(1);
			expect(response).toEqual({ accepted: true, parts });
			await expect(asUser.query(api.executor.getJob, jobArgs)).resolves.toEqual({
				jobId,
				status: kind === 'complete' ? 'completed' : 'failed',
				...(kind === 'complete' ? { result: commandResult } : { error: 'boom' }),
				part: parts[0]
			});

			await t.run(async (ctx) => {
				await ctx.db.patch('runs', runId, { status: 'completed' });
				await patchRunExecution(ctx, runId, { claimExpiresAt: Date.now() - 1 });
			});

			await expect(finish(true)).resolves.toEqual(response);
			await expect(finish(false)).resolves.toBe(true);

			const rejectedRetry =
				kind === 'complete'
					? asUser.mutation(api.executor.fail, { ...auth, error: 'late', returnParts: true })
					: asUser.mutation(api.executor.complete, {
							...auth,
							result: commandResult,
							returnParts: true
						});

			await expect(rejectedRetry).resolves.toEqual({ accepted: false, parts });
		}
	);

	it.each(['complete', 'fail'] as const)(
		'returns no parts when %s is rejected before settlement',
		async (kind) => {
			const t = initConvexTest();

			const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
				executionSecret: `executor-rejected-parts-${kind}`,
				claimExpiresAt: Date.now() - 1
			});

			const auth = { runId, jobId, claimId, executionSecret, returnParts: true };

			const response =
				kind === 'complete'
					? await asUser.mutation(api.executor.complete, { ...auth, result: commandResult })
					: await asUser.mutation(api.executor.fail, { ...auth, error: 'late' });

			expect(response).toEqual({ accepted: false, parts: [] });
		}
	);

	it.each(['text', 'image'] as const)(
		'persists parse_file path jobs and %s results',
		async (mode) => {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t);
			const executionSecret = `parse-${mode}`;
			const claimId = `claim-${mode}`;

			const { runId } = await createQueuedRun(
				t,
				asUser,
				threadId,
				`submission-${mode}`,
				executionSecret,
				'Parse this file'
			);

			await asUser.mutation(api.agentRuntime.start, { runId, claimId, executionSecret });

			const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
				runId,
				claimId,
				...toolTranscriptAssignment(runId, claimId),
				executionSecret,
				kind: 'parse_file',
				callId: `call-${mode}`,
				payload: { path: '/cache/attachments/source' }
			});

			await expect(
				asUser.mutation(api.executor.complete, {
					runId,
					claimId,
					executionSecret,
					jobId,
					result:
						mode === 'text'
							? {
									outputType: 'text',
									path: '/cache/parse_file/result.md',
									source: { type: 'path', path: '/cache/attachments/source' },
									format: 'rtf',
									charCount: 5,
									preview: 'hello',
									truncated: false
								}
							: {
									outputType: 'image',
									path: '/cache/parse_file/result.png',
									source: { type: 'path', path: '/cache/attachments/source' },
									mediaType: 'image/png',
									byteSize: 123,
									width: 1,
									height: 1
								}
				})
			).resolves.toBe(true);
			const parts = await readTranscriptRange(asUser, threadId, 0, 3);
			expect(
				parts.parts.some(
					(part) => part.tool?.name === 'parse_file' && part.tool.status === 'completed'
				)
			).toBe(true);

			for (const part of parts.parts.filter((part) => part.kind === 'tool')) {
				expect(part.tool).not.toHaveProperty('input');
			}
		}
	);

	it.each(['scrape_url', 'screenshot_url'] as const)(
		'persists %s local image references without file bytes',
		async (kind) => {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t);
			const executionSecret = 'web-image-secret';
			const claimId = 'claim-image';

			const result = {
				outputType: 'image' as const,
				url: 'https://example.com/image',
				path: '/threads/thread/parse_file/image.png',
				mediaType: 'image/png',
				byteSize: 80,
				width: 1280,
				height: 720
			};

			const { runId } = await createQueuedRun(
				t,
				asUser,
				threadId,
				'web-image',
				executionSecret,
				'Read this image'
			);

			await asUser.mutation(api.agentRuntime.start, { runId, claimId, executionSecret });

			const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
				runId,
				claimId,
				...toolTranscriptAssignment(runId, claimId),
				executionSecret,
				kind,
				payload: { url: result.url }
			});

			await expect(
				asUser.mutation(api.executor.complete, {
					runId,
					claimId,
					executionSecret,
					jobId,
					result
				})
			).resolves.toBe(true);
			const job = await t.run(async (ctx) => ctx.db.get('executorJobs', jobId));
			expect(job?.result).toEqual(result);
			const parts = await readTranscriptRange(asUser, threadId, 0, 3);
			expect(parts.parts.find((part) => part.tool?.status === 'completed')?.tool?.output).toEqual(
				result
			);
		}
	);

	it.each([
		'exec_cmd',
		'control_cmd',
		'poll_cmd',
		'exec_command',
		'control_command',
		'poll_command',
		'write_stdin'
	] as const)('persists %s jobs and flat command results without a sessionId', async (kind) => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = `command-${kind}-secret`;
		const claimId = `command-${kind}-claim`;

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			`command-${kind}`,
			executionSecret,
			'Control the command'
		);

		await asUser.mutation(api.agentRuntime.start, { runId, claimId, executionSecret });

		const payload =
			kind === 'exec_cmd' || kind === 'exec_command'
				? { cmd: 'echo ok', workdir: '/workspace', yieldTimeMs: 0 }
				: kind === 'control_cmd' || kind === 'control_command'
					? { sessionId: '1', action: 'write' as const, chars: 'x'.repeat(500_000) }
					: kind === 'write_stdin'
						? { sessionId: '1', chars: 'x'.repeat(500_000), terminate: false }
						: { sessionId: '1', yieldTimeMs: 0 };

		const displayInput =
			kind === 'exec_cmd' || kind === 'exec_command'
				? { cmd: 'echo ok', workdir: '/workspace' }
				: kind === 'control_cmd' || kind === 'control_command'
					? { sessionId: '1', action: 'write' }
					: { sessionId: '1' };

		const assignment = toolTranscriptAssignment(runId, claimId);

		const { jobId } =
			kind === 'exec_cmd' || kind === 'control_cmd' || kind === 'poll_cmd'
				? await asUser.mutation(api.agentRuntime.beginToolJob, {
						runId,
						claimId,
						...assignment,
						executionSecret,
						kind,
						callId: `call-${kind}`,
						payload
					})
				: await t.run(async (ctx) => {
						const run = await ctx.db.get('runs', runId);

						if (!run) throw new Error('Missing historical run fixture.');

						return await beginExecutorJob(ctx, {
							run,
							claimId,
							...assignment,
							kind,
							callId: `call-${kind}`,
							payload
						});
					});

		const result = {
			command: 'echo ok',
			workdir: '/',
			output: 'ok\n',
			exitCode: 0,
			success: true,
			running: false,
			timedOut: false,
			completeLogPath: '/transcripts/command/output.log',
			eventsPath: '/transcripts/command/events.jsonl'
		};

		await expect(
			asUser.mutation(api.executor.complete, {
				runId,
				claimId,
				executionSecret,
				jobId,
				result
			})
		).resolves.toBe(true);

		const job = await t.run(async (ctx) => ctx.db.get('executorJobs', jobId));
		expect(job).toMatchObject({ kind, payload, status: 'completed', result });
		expect(job?.result).not.toHaveProperty('sessionId');

		const parts = await readTranscriptRange(asUser, threadId, 0, 3);
		expect(parts.parts.filter((part) => part.tool?.name === kind).map((part) => part.tool)).toEqual(
			[
				expect.objectContaining({ status: 'started', input: displayInput, callId: `call-${kind}` }),
				expect.objectContaining({
					status: 'completed',
					input: displayInput,
					callId: `call-${kind}`
				})
			]
		);
	});

	it.each([
		'exec_cmd',
		'control_cmd',
		'poll_cmd',
		'exec_command',
		'control_command',
		'poll_command',
		'write_stdin'
	] as const)('fails %s jobs', async (kind) => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = `command-${kind}-fail-secret`;
		const claimId = `command-${kind}-fail-claim`;

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			`command-${kind}-fail`,
			executionSecret,
			'Control the command'
		);

		await asUser.mutation(api.agentRuntime.start, { runId, claimId, executionSecret });

		const payload =
			kind === 'exec_cmd' || kind === 'exec_command'
				? { cmd: 'missing-command' }
				: kind === 'control_cmd' || kind === 'control_command'
					? { sessionId: '1', action: 'terminate' as const }
					: { sessionId: '1' };

		const assignment = toolTranscriptAssignment(runId, claimId);

		const { jobId } =
			kind === 'exec_cmd' || kind === 'control_cmd' || kind === 'poll_cmd'
				? await asUser.mutation(api.agentRuntime.beginToolJob, {
						runId,
						claimId,
						...assignment,
						executionSecret,
						kind,
						payload
					})
				: await t.run(async (ctx) => {
						const run = await ctx.db.get('runs', runId);

						if (!run) throw new Error('Missing historical run fixture.');

						return await beginExecutorJob(ctx, { run, claimId, ...assignment, kind, payload });
					});

		await expect(
			asUser.mutation(api.executor.fail, {
				runId,
				claimId,
				executionSecret,
				jobId,
				error: 'unknown command session: 1'
			})
		).resolves.toBe(true);

		const job = await t.run(async (ctx) => ctx.db.get('executorJobs', jobId));
		expect(job).toMatchObject({
			kind,
			status: 'failed',
			error: 'unknown command session: 1'
		});

		const parts = await readTranscriptRange(asUser, threadId, 0, 3);
		expect(parts.parts.filter((part) => part.tool?.name === kind).map((part) => part.tool)).toEqual(
			[
				expect.objectContaining({ status: 'started', input: payload }),
				expect.objectContaining({ status: 'failed', input: payload })
			]
		);
	});

	it.each(['pending', 'answered', 'timedOut', 'skipped'] as const)(
		'persists compact question results for %s questions',
		async (status) => {
			const t = initConvexTest();
			const answered = status === 'answered';

			const resultsByClient = {
				current: { status, ...(answered && { answer: { optionId: 'safe' } }) },
				...(answered && {
					connected: {
						status,
						answer: { optionId: 'connected' },
						access: {
							integration: 'github',
							clis: [{ command: 'gh' }],
							mcpServers: [
								{
									integration: 'remote:work-tracker',
									name: 'Work tracker',
									tools: [
										{
											path: 'remote:work-tracker/search',
											description: 'Search issues',
											policy: 'enabled'
										}
									]
								}
							]
						},
						skills: [{ name: 'github', description: 'Work with GitHub repositories.' }]
					}
				}),
				released: {
					pending: status === 'pending',
					timedOut: status === 'timedOut',
					skipped: status === 'skipped',
					...(answered && { answer: { optionId: 'safe', optionLabel: 'Safe' } })
				}
			} satisfies Record<string, Infer<typeof vPollQuestionResult>>;

			for (const kind of ['ask_question', 'request_integration', 'poll_question'] as const) {
				for (const [client, pollResult] of Object.entries(resultsByClient)) {
					const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
						executionSecret: `compact-question-${kind}-${client}-${status}`
					});

					const questionId = await t.run(async (ctx) => {
						const run = await ctx.db.get('runs', runId);

						if (!run) throw new Error('Run not found');

						return ctx.db.insert('agentQuestions', {
							threadId: run.threadId,
							runId,
							jobId,
							question: 'Which configuration?',
							options: [{ id: 'safe', label: 'Safe' }],
							status,
							sequence: 1
						});
					});

					await t.run(async (ctx) => {
						await ctx.db.patch('executorJobs', jobId, {
							kind,
							status: 'claimed',
							payload:
								kind === 'ask_question'
									? { question: 'Which configuration?', options: [{ id: 'safe', label: 'Safe' }] }
									: kind === 'request_integration'
										? { integration: 'github' }
										: { questionId }
						});
					});

					const result = kind === 'poll_question' ? pollResult : { ...pollResult, questionId };

					await expect(
						asUser.mutation(api.executor.complete, {
							runId,
							claimId,
							executionSecret,
							jobId,
							result
						})
					).resolves.toBe(true);

					const stored = await t.run(async (ctx) => ctx.db.get('executorJobs', jobId));

					expect(stored?.result).toEqual(result);
					await expect(
						asUser.query(api.executor.getJob, { runId, jobId, executionSecret })
					).resolves.toMatchObject({
						status: 'completed',
						result,
						part: { tool: { status: 'completed', output: result } }
					});
				}
			}
		}
	);

	it('completes the active job without changing the running status', async () => {
		const t = initConvexTest();

		const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
			executionSecret: 'executor-complete-secret'
		});

		await expect(
			asUser.mutation(api.executor.complete, {
				jobId,
				result: commandResult,
				runId,
				claimId,
				executionSecret
			})
		).resolves.toBe(true);

		const state = await t.run(async (ctx) => ({
			job: await ctx.db.get('executorJobs', jobId),
			run: await getRunWithExecution(ctx.db, runId)
		}));

		expect(state.job).toMatchObject({
			status: 'completed',
			result: {
				output: 'hi',
				exitCode: 0,
				success: true,
				running: false,
				timedOut: false,
				completeLogPath: '/transcripts/command/output.log',
				eventsPath: '/transcripts/command/events.jsonl'
			}
		});
		expect(state.job?.completedAt).toBeTypeOf('number');
		expect(state.run?.status).toBe('running');
		expect(state.run?.activeJobId ?? undefined).toBeUndefined();
	});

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

	it('is idempotent for an already completed job and ignores terminal runs', async () => {
		const t = initConvexTest();

		const { asUser, runId, jobId, claimId, executionSecret } = await seedRunWithJob(t, {
			jobStatus: 'completed',
			runStatus: 'running',
			executionSecret: 'executor-idempotent-secret'
		});

		await t.run(async (ctx) => {
			await ctx.db.patch('executorJobs', jobId, { result: commandResult, completedAt: 1 });
		});

		await expect(
			asUser.mutation(api.executor.complete, {
				jobId,
				result: commandResult,
				runId,
				claimId,
				executionSecret
			})
		).resolves.toBe(true);
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', runId))?.status)).toBe('running');

		await t.run((ctx) => ctx.db.patch('runs', runId, { status: 'completed', completedAt: 2 }));
		await t.mutation(internal.runCleanup.continueCleanup, {
			runId,
			completedAt: 2,
			jobCursor: -1,
			questionCursor: null
		});
		await expect(
			asUser.mutation(api.executor.complete, {
				jobId,
				result: commandResult,
				runId,
				claimId,
				executionSecret
			})
		).resolves.toBe(true);

		const {
			asUser: asUser2,
			runId: terminalRunId,
			jobId: terminalJobId,
			claimId: terminalClaimId,
			executionSecret: terminalSecret
		} = await seedRunWithJob(t, {
			runStatus: 'completed',
			executionSecret: 'executor-terminal-secret'
		});

		await expect(
			asUser2.mutation(api.executor.complete, {
				jobId: terminalJobId,
				result: commandResult,
				runId: terminalRunId,
				claimId: terminalClaimId,
				executionSecret: terminalSecret
			})
		).resolves.toBe(false);
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', terminalRunId))?.status)).toBe(
			'completed'
		);
	});

	it('fails a job and clears activeJobId only when it matches', async () => {
		const t = initConvexTest();

		const matching = await seedRunWithJob(t, {
			activeJobMatches: true,
			executionSecret: 'executor-fail-match-secret'
		});

		await expect(
			matching.asUser.mutation(api.executor.fail, {
				jobId: matching.jobId,
				error: 'boom',
				runId: matching.runId,
				claimId: matching.claimId,
				executionSecret: matching.executionSecret
			})
		).resolves.toBe(true);
		expect(
			await t.run(async (ctx) => ({
				job: await ctx.db.get('executorJobs', matching.jobId),
				run: await getRunWithExecution(ctx.db, matching.runId)
			}))
		).toMatchObject({
			job: { status: 'failed', error: 'boom' },
			run: { status: 'running' }
		});
		await expect(
			matching.asUser.mutation(api.executor.fail, {
				jobId: matching.jobId,
				error: 'boom',
				runId: matching.runId,
				claimId: matching.claimId,
				executionSecret: matching.executionSecret
			})
		).resolves.toBe(true);
		expect(
			(await t.run(
				async (ctx) => (await getRunWithExecution(ctx.db, matching.runId))?.activeJobId
			)) ?? undefined
		).toBeUndefined();

		const mismatched = await seedRunWithJob(t, {
			activeJobMatches: false,
			executionSecret: 'executor-fail-mismatch-secret'
		});

		const before = await t.run(async (ctx) => getRunWithExecution(ctx.db, mismatched.runId));
		await expect(
			mismatched.asUser.mutation(api.executor.fail, {
				jobId: mismatched.jobId,
				error: 'boom',
				runId: mismatched.runId,
				claimId: mismatched.claimId,
				executionSecret: mismatched.executionSecret
			})
		).resolves.toBe(true);
		const after = await t.run(async (ctx) => getRunWithExecution(ctx.db, mismatched.runId));
		expect(after?.status).toBe(before?.status);
		expect(after?.activeJobId).toBe(before?.activeJobId);
		expect(
			await t.run(async (ctx) => (await ctx.db.get('executorJobs', mismatched.jobId))?.status)
		).toBe('failed');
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
