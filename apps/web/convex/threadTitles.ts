import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { z } from 'zod';
import { internal } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import {
	action,
	internalMutation,
	internalQuery,
	mutation,
	type MutationCtx,
	type QueryCtx
} from '@convex/_generated/server';
import schema from '@convex/schema';
import { getOwnedRun, getOwnedThreadRecord } from '@convex/lib/access';
import { constantTimeEqual, executionSecretHash, getUserId } from '@convex/lib/auth';
import { issueGatewayCredentialFor } from '@convex/lib/gatewayCredential';
import { modelGatewayOrigin } from '@convex/lib/gatewayFetch';
import { enabledProviders } from '@convex/lib/providerOrder';
import { getObjectJson, transcriptBlobKey } from '@convex/lib/r2';
import { firstUserPromptPart } from '@convex/lib/transcriptParts';
import {
	defaultThreadTitleModel,
	getUiPreferences,
	vThreadTitleModel
} from '@convex/lib/uiPreferences';
import { type CompletionProvider, vCompletionProvider } from '@convex/lib/validators';
import { issueUserCredential, vUserCredential } from '@convex/providerCredentials';

const REQUEST_TTL_MS = 5 * 60_000;

const grantArgs = { requestId: v.id('threadTitleRequests'), secret: v.string() };

type Grant = ObjectType<typeof grantArgs>;

const vTitleRequest = v.object({
	...grantArgs,
	...vThreadTitleModel.fields,
	enabledProviders: v.array(vCompletionProvider),
	gatewayUrl: v.string()
});

type TitleRequest = Infer<typeof vTitleRequest>;

/** Stamping the rename key makes a newer request or a manual rename win over this one. */
async function createRequest(
	ctx: MutationCtx,
	thread: Doc<'threadRecords'>,
	source: Doc<'threadTitleRequests'>['source'],
	knownProviders: CompletionProvider[]
): Promise<TitleRequest> {
	const secret = crypto.randomUUID();
	const renameKey = crypto.randomUUID();
	const expiresAt = Date.now() + REQUEST_TTL_MS;
	await ctx.db.patch('threadRecords', thread._id, { titleRenameKey: renameKey });

	const requestId = await ctx.db.insert('threadTitleRequests', {
		userId: thread.userId,
		threadId: thread._id,
		secretHash: await executionSecretHash(secret),
		renameKey,
		source,
		expiresAt
	});

	await ctx.scheduler.runAt(expiresAt, internal.threadTitles.expire, { requestId });
	const preferences = await getUiPreferences(ctx.db, thread.userId);

	return {
		requestId,
		secret,
		...(preferences?.threadTitleModel ?? defaultThreadTitleModel),
		enabledProviders: enabledProviders(preferences?.providerOrder, knownProviders),
		gatewayUrl: modelGatewayOrigin()
	};
}

export const requestAutomatic = mutation({
	args: { runId: v.id('runs'), knownProviders: v.array(vCompletionProvider) },
	returns: v.union(vTitleRequest, v.null()),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const run = await getOwnedRun(ctx.db, userId, args.runId);
		const thread = await getOwnedThreadRecord(ctx.db, userId, run.threadId);
		const firstPrompt = await firstUserPromptPart(ctx, thread._id);

		if (
			thread.titleRenameKey !== undefined ||
			(firstPrompt && firstPrompt.runId !== run._id) ||
			(await getUiPreferences(ctx.db, userId))?.automaticThreadTitles === false
		) {
			return null;
		}

		return await createRequest(ctx, thread, { kind: 'automatic' }, args.knownProviders);
	}
});

export const requestRegeneration = mutation({
	args: { threadId: v.id('threadRecords'), knownProviders: v.array(vCompletionProvider) },
	returns: vTitleRequest,
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const thread = await getOwnedThreadRecord(ctx.db, userId, args.threadId);

		const latestPart = await ctx.db
			.query('threadTranscriptParts')
			.withIndex('by_threadId_and_number', (query) => query.eq('threadId', thread._id))
			.order('desc')
			.first();

		if (!latestPart) throw new ConvexError('Send a prompt before regenerating the thread title.');

		return await createRequest(
			ctx,
			thread,
			{ kind: 'regeneration', throughNumber: latestPart.number },
			args.knownProviders
		);
	}
});

async function authorize(ctx: QueryCtx, grant: Grant) {
	const request = await ctx.db.get('threadTitleRequests', grant.requestId);

	if (
		!request ||
		request.expiresAt <= Date.now() ||
		!constantTimeEqual(await executionSecretHash(grant.secret), request.secretHash)
	) {
		throw new ConvexError('This title request expired.');
	}

	return request;
}

export const authorizeRequest = internalQuery({
	args: grantArgs,
	returns: schema.doc('threadTitleRequests'),
	handler: authorize
});

const vGatewayCredential = v.object({ token: v.string(), expiresAt: v.number() });

const vTitleCredential = v.union(vGatewayCredential, vUserCredential);

export const issueGatewayCredential = internalMutation({
	args: grantArgs,
	returns: vGatewayCredential,
	handler: async (ctx, grant) =>
		await issueGatewayCredentialFor(ctx, (await authorize(ctx, grant)).userId)
});

export const issueCredential = action({
	args: { ...grantArgs, provider: vCompletionProvider },
	returns: vTitleCredential,
	handler: async (ctx, { provider, ...grant }): Promise<Infer<typeof vTitleCredential>> => {
		if (provider === 'spikonado') {
			return await ctx.runMutation(internal.threadTitles.issueGatewayCredential, grant);
		}

		const request: Doc<'threadTitleRequests'> = await ctx.runQuery(
			internal.threadTitles.authorizeRequest,
			grant
		);

		return await issueUserCredential(provider, request.userId);
	}
});

const vTranscriptEntry = v.union(
	v.object({ kind: v.literal('message'), text: v.string() }),
	v.object({ kind: v.literal('blob'), sha256: v.string() })
);

type TranscriptEntry = Infer<typeof vTranscriptEntry>;

const blobItemsSchema = z.object({
	items: z.array(z.object({ type: z.string(), text: z.string().optional() }))
});

function completionMessages(items: { type: string; text?: string }[]): string[] {
	return items.flatMap((item) => {
		if ((item.type !== 'text' && item.type !== 'reasoning') || !item.text?.trim()) return [];

		return [`${item.type === 'text' ? 'Assistant' : 'Assistant reasoning'}:\n${item.text}`];
	});
}

export const readTranscript = internalQuery({
	args: {
		threadId: v.id('threadRecords'),
		throughNumber: v.number(),
		paginationOpts: paginationOptsValidator
	},
	returns: v.object({ entries: v.array(vTranscriptEntry), cursor: v.string(), done: v.boolean() }),
	handler: async (ctx, args) => {
		const page = await ctx.db
			.query('threadTranscriptParts')
			.withIndex('by_threadId_and_number', (query) =>
				query.eq('threadId', args.threadId).lte('number', args.throughNumber)
			)
			.paginate(args.paginationOpts);

		const entries: TranscriptEntry[] = [];

		for (const part of page.page) {
			if (part.kind === 'prompt' && !part.prompt?.hidden && part.prompt?.text.trim()) {
				entries.push({ kind: 'message', text: `User:\n${part.prompt.text}` });
			} else if (part.kind === 'completion' && part.blob) {
				entries.push({ kind: 'blob', sha256: part.blob.sha256 });
			} else if (part.kind === 'completion' && part.completion) {
				for (const text of completionMessages(part.completion.items)) {
					entries.push({ kind: 'message', text });
				}
			}
		}

		return { entries, cursor: page.continueCursor, done: page.isDone };
	}
});

/** The conversation a regeneration titles. Automatic titles use the prompt the machine sent. */
export const conversation = action({
	args: grantArgs,
	returns: v.string(),
	handler: async (ctx, grant) => {
		const request = await ctx.runQuery(internal.threadTitles.authorizeRequest, grant);

		if (request.source.kind !== 'regeneration') {
			throw new ConvexError('Automatic titles use the first prompt.');
		}

		const messages: string[] = [];
		let cursor: string | null = null;

		while (true) {
			const page: { entries: TranscriptEntry[]; cursor: string; done: boolean } =
				await ctx.runQuery(internal.threadTitles.readTranscript, {
					threadId: request.threadId,
					throughNumber: request.source.throughNumber,
					paginationOpts: { numItems: 100, cursor, maximumBytesRead: 1_000_000 }
				});

			for (const entry of page.entries) {
				if (entry.kind === 'message') {
					messages.push(entry.text);
				} else {
					const key = transcriptBlobKey(request.threadId, entry.sha256);
					const { items } = await getObjectJson(key, blobItemsSchema);

					messages.push(...completionMessages(items));
				}
			}

			if (page.done) break;
			cursor = page.cursor;
		}

		if (messages.length === 0) {
			throw new ConvexError('No conversation text to generate a title from.');
		}

		return messages.join('\n\n');
	}
});

export const apply = mutation({
	args: { ...grantArgs, title: v.string() },
	returns: v.null(),
	handler: async (ctx, { title, ...grant }) => {
		const request = await authorize(ctx, grant);
		await ctx.db.delete('threadTitleRequests', request._id);
		const thread = await ctx.db.get('threadRecords', request.threadId);
		const normalized = title.replace(/\s+/gu, ' ').trim();

		if (!thread || thread.titleRenameKey !== request.renameKey || !normalized) return null;

		if (
			request.source.kind === 'automatic' &&
			(await getUiPreferences(ctx.db, request.userId))?.automaticThreadTitles === false
		) {
			return null;
		}

		await ctx.db.patch('threadRecords', thread._id, { title: normalized });

		return null;
	}
});

export const expire = internalMutation({
	args: { requestId: v.id('threadTitleRequests') },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (await ctx.db.get('threadTitleRequests', args.requestId)) {
			await ctx.db.delete('threadTitleRequests', args.requestId);
		}

		return null;
	}
});

/** Released UIs regenerate through Convex. See BACKWARDS_COMPATIBILITY.md. */
export const regenerate = action({
	args: { threadId: v.id('threadRecords') },
	returns: v.null(),
	handler: () => {
		throw new ConvexError('Update Sprocket to regenerate thread titles.');
	}
});
