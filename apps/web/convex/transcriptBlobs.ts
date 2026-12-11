import { ConvexError, v } from 'convex/values';
import { internal } from '@convex/_generated/api';
import { internalAction, mutation } from '@convex/_generated/server';
import type { Id } from '@convex/_generated/dataModel';
import { getOwnedThreadRecord, getOwnedThreadRecordByString } from '@convex/lib/access';
import { toAgentToolConvexError } from '@convex/lib/agentErrors';
import { getExecutionRunRecord, getUserId } from '@convex/lib/auth';
import {
	deleteObject,
	deleteRetryDelayMs,
	listObjectKeys,
	presignDownload,
	presignUpload,
	SHA256_HEX,
	transcriptBlobKey,
	transcriptBlobPrefix,
	vUpload
} from '@convex/lib/r2';
import { vTranscriptBlob } from '@convex/lib/validators';

const MAX_BLOB_BYTES = 64 * 1024 * 1024;

const MAX_DOWNLOADS_PER_CALL = 100;

const DELETE_CONCURRENCY = 50;

const vSha256s = v.array(v.string());

async function downloadUrls(threadId: Id<'threadRecords'>, sha256s: string[]): Promise<string[]> {
	if (sha256s.length > MAX_DOWNLOADS_PER_CALL || !sha256s.every((sha) => SHA256_HEX.test(sha))) {
		throw new ConvexError('Invalid transcript body hashes.');
	}

	return await Promise.all(sha256s.map((sha) => presignDownload(transcriptBlobKey(threadId, sha))));
}

/** A mutation because signed URLs expire, and Convex caches query results. */
export const downloadUrlsForThread = mutation({
	args: { threadId: v.id('threadRecords'), sha256s: vSha256s },
	returns: v.array(v.string()),
	handler: async (ctx, args) => {
		const thread = await getOwnedThreadRecord(ctx.db, await getUserId(ctx), args.threadId);

		return await downloadUrls(thread._id, args.sha256s);
	}
});

export const downloadUrlsForRun = mutation({
	args: {
		runId: v.id('runs'),
		executionSecret: v.string(),
		/** Any thread of the run's user. Defaults to the run's thread. */
		threadId: v.optional(v.string()),
		sha256s: vSha256s
	},
	returns: v.array(v.string()),
	handler: async (ctx, args) => {
		try {
			const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);

			const thread = await getOwnedThreadRecordByString(
				ctx.db,
				run.userId,
				args.threadId ?? run.threadId
			);

			return await downloadUrls(thread._id, args.sha256s);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

/** Refuses deleted threads, so their delayed `deleteThreadBlobs` runs after every URL expires. */
export const prepareUploadForRun = mutation({
	args: { runId: v.id('runs'), executionSecret: v.string(), blob: vTranscriptBlob },
	returns: vUpload,
	handler: async (ctx, args) => {
		try {
			const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);
			await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
			const { sha256, size } = args.blob;

			if (!SHA256_HEX.test(sha256) || !Number.isSafeInteger(size) || size <= 0) {
				throw new Error('Invalid transcript body.');
			}

			if (size > MAX_BLOB_BYTES) throw new Error('Transcript body is too large.');

			return await presignUpload(transcriptBlobKey(run.threadId, sha256), args.blob);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const deleteThreadBlobs = internalAction({
	args: { threadId: v.string(), attempt: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const attempt = args.attempt ?? 0;

		try {
			const keys = await listObjectKeys(transcriptBlobPrefix(args.threadId));

			for (let start = 0; start < keys.length; start += DELETE_CONCURRENCY) {
				await Promise.all(keys.slice(start, start + DELETE_CONCURRENCY).map(deleteObject));
			}

			if (keys.length > 0) {
				await ctx.scheduler.runAfter(0, internal.transcriptBlobs.deleteThreadBlobs, {
					threadId: args.threadId
				});
			}
		} catch (error) {
			console.error(`Transcript body delete attempt ${attempt + 1} failed; retrying.`, error);

			await ctx.scheduler.runAfter(
				deleteRetryDelayMs(attempt),
				internal.transcriptBlobs.deleteThreadBlobs,
				{ threadId: args.threadId, attempt: attempt + 1 }
			);
		}

		return null;
	}
});
