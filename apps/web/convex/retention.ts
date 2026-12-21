import { v } from 'convex/values';
import { internal } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { internalMutation, type QueryCtx } from '@convex/_generated/server';
import { deleteThread } from '@convex/lib/threadDeletion';
import { hierarchyState, subtreeSummary } from '@convex/lib/threadHierarchy';
import {
	cloudRetention,
	DEFAULT_LOCAL_RETENTION,
	FREE_CLOUD_RETENTION,
	retentionMs
} from '@convex/lib/threadRetention';
import { hasPaidPlan } from '@convex/lib/tiers';
import { getUiPreferences } from '@convex/lib/uiPreferences';

const USER_BATCH_SIZE = 64;

const THREAD_BATCH_SIZE = 16;

export async function resolveThreadRetention(ctx: QueryCtx, userId: string) {
	const [preferences, paid] = await Promise.all([
		getUiPreferences(ctx.db, userId),
		hasPaidPlan(ctx, userId)
	]);

	return {
		cloud: cloudRetention(preferences?.cloudThreadRetention, paid),
		cloudMax: paid ? ('forever' as const) : FREE_CLOUD_RETENTION,
		local: preferences?.localThreadRetention ?? DEFAULT_LOCAL_RETENTION
	};
}

async function isExpired(ctx: QueryCtx, root: Doc<'threadRecords'>, cutoff: number) {
	const lastActivityAt = (await hierarchyState(ctx.db, root._id))?.lastActivityAt;

	if (lastActivityAt !== undefined && lastActivityAt >= cutoff) return false;

	return !(await subtreeSummary(ctx.db, root)).anyActive;
}

/** Walks thread owners with a skip scan, so users who keep threads forever cost one read a day. */
export const sweep = internalMutation({
	args: { afterUserId: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const now = Date.now();
		let afterUserId = args.afterUserId;

		for (let scanned = 0; scanned < USER_BATCH_SIZE; scanned += 1) {
			const after = afterUserId;

			const next = await ctx.db
				.query('threadRecords')
				.withIndex('by_userId_parentThreadId', (query) =>
					after === undefined ? query : query.gt('userId', after)
				)
				.first();

			if (!next) return null;

			const userId = next.userId;
			afterUserId = userId;

			const cutoff = now - retentionMs((await resolveThreadRetention(ctx, userId)).cloud);

			if (!Number.isFinite(cutoff)) continue;

			const stale = await ctx.db
				.query('threadRecords')
				.withIndex('by_userId_and_parentThreadId_and_lastMessageAt', (query) =>
					query.eq('userId', userId).eq('parentThreadId', undefined).lt('lastMessageAt', cutoff)
				)
				.first();

			if (stale) await ctx.scheduler.runAfter(0, internal.retention.sweepUser, { userId, cutoff });
		}

		await ctx.scheduler.runAfter(0, internal.retention.sweep, { afterUserId });

		return null;
	}
});

export const sweepUser = internalMutation({
	args: { userId: v.string(), cutoff: v.number(), cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		// The setting may have changed since this sweep was queued; never delete more than it allows now.
		const cutoff = Math.min(
			args.cutoff,
			Date.now() - retentionMs((await resolveThreadRetention(ctx, args.userId)).cloud)
		);

		if (!Number.isFinite(cutoff)) return null;

		const roots = await ctx.db
			.query('threadRecords')
			.withIndex('by_userId_and_parentThreadId_and_lastMessageAt', (query) =>
				query
					.eq('userId', args.userId)
					.eq('parentThreadId', undefined)
					.lt('lastMessageAt', args.cutoff)
			)
			.paginate({ cursor: args.cursor ?? null, numItems: THREAD_BATCH_SIZE });

		for (const root of roots.page) {
			if (root.lastMessageAt < cutoff && (await isExpired(ctx, root, cutoff))) {
				await deleteThread(ctx, root);
			}
		}

		if (!roots.isDone) {
			await ctx.scheduler.runAfter(0, internal.retention.sweepUser, {
				...args,
				cursor: roots.continueCursor
			});
		}

		return null;
	}
});
