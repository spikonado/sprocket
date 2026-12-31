import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import {
	createQueuedRun,
	expectThreadFound,
	initConvexTest,
	readTranscriptRange,
	seedOwnedThread,
	toolTranscriptAssignment,
	startRun
} from './test.setup';

describe('numbered transcript parts', () => {
	it('stores R2 bodies as blobs and asks old readers to update', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'blob-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'blob', executionSecret);
		const base = { runId, claimId: 'blob-claim', executionSecret };
		const completionBlob = { sha256: 'a'.repeat(64), size: 4096 };
		const resultBlob = { sha256: 'b'.repeat(64), size: 8192 };

		await startRun(t, base);
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, { ...base, attemptSeq: 1 });

		const call = {
			type: 'tool-call' as const,
			callId: 'call',
			toolInvocationId: 'blob-invocation',
			name: 'exec_cmd',
			input: { cmd: 'pwd' }
		};

		await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...base,
			attemptSeq: 1,
			streamId: 'blob-stream',
			items: [call],
			blob: completionBlob
		});

		const jobArgs = {
			...base,
			attemptSeq: 1,
			streamId: 'blob-stream',
			callId: call.callId,
			toolInvocationId: call.toolInvocationId,
			kind: 'exec_cmd' as const,
			payload: call.input
		};

		await expect(
			asUser.mutation(api.agentRuntime.beginToolJob, { ...jobArgs, callId: 'wrong' })
		).rejects.toThrow('Tool invocation does not match a saved completion call.');

		const job = await asUser.mutation(api.agentRuntime.beginToolJob, jobArgs);

		await asUser.mutation(api.executor.complete, {
			...base,
			jobId: job.jobId,
			result: {
				output: 'large',
				running: false,
				completeLogPath: '/transcripts/command/output.log'
			},
			resultBlob
		});

		const range = { threadId, start: 0, end: 4, order: 'asc' as const };

		const page = expectThreadFound(
			await asUser.query(api.transcript.getPartsPage, { ...range, blobs: true })
		);

		expect(
			page.parts.map(({ kind, blob, completion, tool }) => ({
				kind,
				blob,
				completion,
				tool: tool?.output
			}))
		).toEqual([
			{ kind: 'prompt', blob: undefined, completion: undefined, tool: undefined },
			{ kind: 'completion', blob: completionBlob, completion: undefined, tool: undefined },
			{ kind: 'tool', blob: undefined, completion: undefined, tool: undefined },
			{ kind: 'tool', blob: resultBlob, completion: undefined, tool: undefined }
		]);
		await expect(asUser.query(api.transcript.getPartsPage, range)).rejects.toThrow(
			'Update Sprocket to open this thread.'
		);

		await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...base,
			attemptSeq: 1,
			streamId: 'custom-section',
			items: [{ type: 'reasoning', id: 'thinking', text: 'Review output' }],
			work: { ranges: [{ start: 0, end: 1, sectionKey: 'custom' }] },
			blob: { sha256: 'd'.repeat(64), size: 4096 }
		});

		const next = await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...base,
			attemptSeq: 1,
			streamId: 'blob-stream-2',
			items: [{ ...call, callId: 'call-2', toolInvocationId: 'blob-invocation-2' }],
			blob: { sha256: 'c'.repeat(64), size: 4096 },
			returnParts: true
		});

		expect(next).toMatchObject({
			completion: { work: { ranges: [{ sectionKey: expect.stringMatching(/:section:2$/u) }] } }
		});
	});

	it('accepts completion tool calls nested deeper than 8 levels', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'transcript-deep-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-deep',
			executionSecret,
			'Design enclosure'
		);

		await startRun(t, { claimId: 'claim-deep', runId, executionSecret });
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId: 'claim-deep',
			attemptSeq: 1,
			executionSecret
		});

		const deepPayload = {
			arguments: {
				commands: [
					{
						command: 'solid.fillet',
						params: { edges: [[28, 51, 4.5]] }
					}
				]
			},
			path: 'built-in:local:solidcraft/batch'
		};

		const items = [
			{
				type: 'tool-call' as const,
				callId: 'call_deep',
				toolInvocationId: 'inv-deep',
				name: 'service_call',
				input: deepPayload,
				providerMetadata: {
					rigNative: {
						functionCall: {
							args: deepPayload,
							id: 'call_deep',
							name: 'service_call'
						}
					}
				},
				startedAt: 1_000,
				completedAt: 2_000
			}
		];

		const sectionKey = `agent:${runId}:claim-deep:1:section:1`;

		const saved = await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			runId,
			claimId: 'claim-deep',
			attemptSeq: 1,
			streamId: 'stream-deep',
			items,
			work: { ranges: [{ start: 0, end: 1, sectionKey }] },
			toolInvocations: [{ callId: 'call_deep', toolInvocationId: 'inv-deep', sectionKey }],
			executionSecret
		});

		expect(saved).toMatchObject({ number: 1 });
		const parts = await readTranscriptRange(asUser, threadId, 1, 2);
		expect(parts.parts[0]?.completion?.items).toEqual(items);
	});

	it('accepts encrypted-only reasoning without a work assignment', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'transcript-empty-reasoning-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-empty-reasoning',
			executionSecret,
			'Write code'
		);

		await startRun(t, { claimId: 'claim-empty-reasoning', runId, executionSecret });
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId: 'claim-empty-reasoning',
			attemptSeq: 1,
			executionSecret
		});

		const items = [
			{
				type: 'reasoning' as const,
				id: 'stream-1:reasoning:empty',
				text: '',
				turnId: 'stream-1',
				providerMetadata: {
					openai: { itemId: 'rs_empty', reasoningEncryptedContent: 'envelope' }
				}
			},
			{
				type: 'reasoning' as const,
				id: 'stream-1:reasoning:visible',
				text: 'Thinking',
				turnId: 'stream-1'
			}
		];

		const sectionKey = `agent:${runId}:claim-empty-reasoning:1:section:1`;

		const part = await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			runId,
			claimId: 'claim-empty-reasoning',
			attemptSeq: 1,
			streamId: 'stream-1',
			items,
			work: { ranges: [{ start: 1, end: 2, sectionKey }] },
			toolInvocations: [],
			sections: [{ sectionKey, sectionOrdinal: 1, closed: true }],
			executionSecret
		});

		expect(part).toMatchObject({ completion: { items } });

		await expect(
			asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
				runId,
				claimId: 'claim-empty-reasoning',
				attemptSeq: 1,
				streamId: 'stream-1-bad-work',
				items,
				work: { ranges: [{ start: 0, end: 2, sectionKey }] },
				toolInvocations: [],
				sections: [{ sectionKey, sectionOrdinal: 1, closed: true }],
				executionSecret
			})
		).rejects.toThrow('Invalid work assignment.');
	});

	it('persists a tool call before its job starts', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'transcript-call-first-secret';
		const claimId = 'claim-call-first';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-call-first',
			executionSecret,
			'Use a tool'
		);

		await startRun(t, { claimId, runId, executionSecret });
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId,
			attemptSeq: 1,
			executionSecret
		});

		const assignment = toolTranscriptAssignment(runId, claimId, 1, 1, 'stream-tool');

		await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			runId,
			claimId,
			attemptSeq: 1,
			streamId: 'stream-tool',
			items: [
				{
					type: 'tool-call',
					partId: 'stream-tool:tool:c1',
					callId: 'c1',
					name: 'exec_cmd',
					input: { cmd: 'echo hi' },
					turnId: 'stream-tool'
				}
			],
			work: { ranges: [{ start: 0, end: 1, sectionKey: assignment.sectionKey }] },
			toolInvocations: [
				{
					callId: 'c1',
					toolInvocationId: assignment.toolInvocationId,
					sectionKey: assignment.sectionKey
				}
			],
			sections: [{ sectionKey: assignment.sectionKey, sectionOrdinal: 1, closed: false }],
			executionSecret
		});
		await asUser.mutation(api.agentRuntime.beginToolJob, {
			claimId,
			runId,
			...assignment,
			kind: 'exec_cmd',
			callId: 'c1',
			payload: { cmd: 'echo hi' },
			executionSecret
		});

		const parts = await readTranscriptRange(asUser, threadId, 0, 3);
		expect(parts.parts.map((part) => part.kind)).toEqual(['prompt', 'completion', 'tool']);
		expect(parts.parts[2]?.tool).toMatchObject({ callId: 'c1', status: 'started' });
	});
});
