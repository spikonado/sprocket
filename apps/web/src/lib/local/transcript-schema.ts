import { convexId } from '$lib/convex-id';
import { z } from 'zod';

export const localTranscriptAttachmentSchema = z.object({
	fileId: convexId<'files'>().optional(),
	name: z.string(),
	mediaType: z.string(),
	size: z.int()
});

const transcriptRowBase = {
	id: z.string(),
	runId: z.string()
};

const mcpToolDisplaySchema = z.object({
	server: z.string().optional(),
	tool: z.string().optional(),
	arguments: z.string().optional(),
	result: z.string().optional()
});

const pollTargetDisplaySchema = z.object({
	kind: z.enum(['command', 'subagent', 'pullRequest', 'question', 'checkout']),
	summary: z.string(),
	state: z.enum(['waiting', 'changed', 'unchanged', 'failed']),
	outcome: z.string().optional(),
	detail: z.string().optional(),
	command: z.string().optional(),
	url: z.string().optional()
});

export const transcriptRowSchema = z.discriminatedUnion('kind', [
	z.object({
		...transcriptRowBase,
		kind: z.literal('prompt'),
		text: z.string(),
		attachments: z.array(localTranscriptAttachmentSchema)
	}),
	z.object({
		...transcriptRowBase,
		kind: z.literal('text'),
		text: z.string(),
		running: z.boolean()
	}),
	z.object({
		...transcriptRowBase,
		kind: z.literal('work'),
		toolCounts: z.record(z.string(), z.int().nonnegative()),
		running: z.boolean()
	}),
	z.object({
		...transcriptRowBase,
		kind: z.literal('reasoning'),
		label: z.string(),
		running: z.boolean(),
		text: z.string().optional()
	}),
	z.object({
		...transcriptRowBase,
		kind: z.literal('tool'),
		name: z.string(),
		label: z.string().optional(),
		title: z.string().optional(),
		summary: z.string(),
		commands: z.array(z.object({ start: z.int().nonnegative(), text: z.string() })).optional(),
		hasMore: z.boolean(),
		status: z.enum(['running', 'completed', 'failed', 'cancelled']),
		error: z.string().optional(),
		action: z
			.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('openFile'),
					name: z.string(),
					path: z.string(),
					fallbackPath: z.string().optional()
				}),
				z.object({ kind: z.literal('openUrl'), url: z.string() }),
				z.object({ kind: z.literal('saveCard') })
			])
			.optional(),
		mcp: mcpToolDisplaySchema.optional(),
		targets: z.array(pollTargetDisplaySchema).optional()
	})
]);

export const transcriptSnapshotSchema = z.object({
	type: z.literal('snapshot'),
	rows: z.array(transcriptRowSchema),
	nextBefore: z.int().nonnegative().nullable(),
	stale: z.boolean()
});

export const transcriptEventSchema = z.union([
	transcriptSnapshotSchema,
	z.object({ type: z.literal('downloading') }),
	z.object({
		type: z.literal('batch'),
		updates: z.array(
			z.discriminatedUnion('type', [
				z.object({ type: z.literal('row'), row: transcriptRowSchema }),
				z.object({
					type: z.literal('append'),
					rowId: z.string(),
					offset: z.int().nonnegative(),
					text: z.string()
				})
			])
		)
	})
]);

export type McpToolDisplay = z.infer<typeof mcpToolDisplaySchema>;

export type PollTargetDisplay = z.infer<typeof pollTargetDisplaySchema>;

export type PollTargetKind = PollTargetDisplay['kind'];

export type TranscriptRow = z.infer<typeof transcriptRowSchema>;

export type TranscriptSnapshot = z.infer<typeof transcriptSnapshotSchema>;

export type TranscriptEvent = z.infer<typeof transcriptEventSchema>;
