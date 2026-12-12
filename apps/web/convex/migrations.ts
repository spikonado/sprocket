import { Migrations } from '@convex-dev/migrations';
import { components, internal } from '@convex/_generated/api';
import { internalMutation } from '@convex/_generated/server';
import type { MutationCtx } from '@convex/_generated/server';
import type { Doc, TableNames } from '@convex/_generated/dataModel';
import { getUserBySubject } from '@convex/lib/auth';
import {
	artifactContent,
	retiredArtifactFields,
	writeArtifactContent
} from '@convex/lib/artifactContents';
import { transcriptContext } from '@convex/lib/contextHandoff';
import { getRunExecutionState } from '@convex/lib/runExecution';
import { requestedServiceTier } from '@convex/lib/serviceTier';
import {
	currentRootInbox,
	findThreadRoot,
	hierarchyState,
	waitingForInput
} from '@convex/lib/threadHierarchy';
import { getOrCreateTranscriptState, withToolInvocationIds } from '@convex/lib/transcriptParts';
import { isRunFinalStatus } from '@convex/lib/validators';
import schema from '@convex/schema';
import {
	BUILT_IN_PREFIX,
	CUSTOM_PREFIX,
	CUSTOM_LOCAL_PREFIX,
	builtInId,
	builtInIntegration,
	remoteMcpIntegration
} from '../../../integrations/catalog';

export const migrations = new Migrations(components.migrations, { schema, internalMutation });

export const backfillThreadServiceTier = migrations.define({
	table: 'threadRecords',
	migrateOne: (_ctx, thread) => ({ serviceTier: requestedServiceTier(thread), fastMode: undefined })
});

export const backfillRunServiceTier = migrations.define({
	table: 'runs',
	migrateOne: (_ctx, run) => ({ serviceTier: requestedServiceTier(run), fastMode: undefined })
});

// Spreads the resync's Dodo list calls so up to ~14k customers stay under Dodo's 240 requests a minute.
const DODO_RESYNC_SPREAD_MS = 60 * 60 * 1_000;

async function moveGrants(ctx: MutationCtx, userId: string): Promise<void> {
	const rows = await ctx.db
		.query('subscriptions')
		.withIndex('by_userId', (query) => query.eq('userId', userId))
		.collect();

	const grants = rows.filter((row) => !row.dodoSubscriptionId && row.tier && row.tier !== 'free');

	if (grants.length === 0) return;

	const winner = grants.reduce((best, row) => {
		const [rowAt, bestAt] = [row.eventAt ?? 0, best.eventAt ?? 0];

		return rowAt > bestAt || (rowAt === bestAt && row.status === 'active') ? row : best;
	});

	if (winner.status === 'active') {
		const user = await getUserBySubject(ctx.db, userId);

		if (!user) {
			console.error(`Tier grant ${winner._id} has no users row; leaving it in place.`);

			return;
		}

		await ctx.db.patch('users', user._id, { grantedTier: user.grantedTier ?? winner.tier });
	}

	for (const grant of grants) await ctx.db.delete('subscriptions', grant._id);
}

function deleteEveryRow(table: TableNames, batchSize?: number) {
	return migrations.define({
		table,
		batchSize,
		migrateOne: async (ctx, row) => {
			await ctx.db.delete(table, row._id);
		}
	});
}

export const backfillToolInvocationIds = migrations.define({
	table: 'threadTranscriptParts',
	migrateOne: (_ctx, part) => {
		if (!part.tool || part.tool.toolInvocationId !== undefined) return;

		return { tool: { ...part.tool, toolInvocationId: part.sourceKey } };
	}
});

export const backfillCompletionToolInvocationIds = migrations.define({
	table: 'threadTranscriptParts',
	migrateOne: (_ctx, part) => {
		const { completion, work } = part;

		if (!completion || !work.toolInvocations?.length) return;

		const items = withToolInvocationIds(completion.items, work.toolInvocations);

		if (items.some((item, index) => item !== completion.items[index])) {
			return { completion: { ...completion, items } };
		}
	}
});

export const removeArtifactTypes = migrations.define({
	table: 'artifacts',
	batchSize: 8,
	migrateOne: (_ctx, artifact) => {
		if (artifact.type === undefined) return;

		return { type: undefined };
	}
});

export const splitArtifactContents = migrations.define({
	table: 'artifacts',
	batchSize: 8,
	migrateOne: async (ctx, artifact) => {
		const content = await artifactContent(ctx, artifact);
		await writeArtifactContent(ctx, artifact, content);

		return retiredArtifactFields;
	}
});

// Run only after released registry subscribers have aged out and their API shim is removed.
export const clearArtifactRegistries = deleteEveryRow('artifactRegistries');

export const moveTranscriptContext = migrations.define({
	table: 'threadRecords',
	migrateOne: async (ctx, thread) => {
		if (Object.values(transcriptContext(null, thread)).every((value) => value === undefined)) {
			return;
		}

		const state = await getOrCreateTranscriptState(ctx, thread._id);
		await ctx.db.patch('threadTranscriptStates', state._id, transcriptContext(state, thread));

		return {
			contextSummary: undefined,
			contextSummaryPartCount: undefined,
			contextSummaryHandoffKey: undefined,
			reasoningStrippedThroughPartNumber: undefined
		};
	}
});

export const dropQuestionAnsweredAt = migrations.define({
	table: 'agentQuestions',
	migrateOne: (_ctx, question) => {
		if (question.answeredAt !== undefined) return { answeredAt: undefined };
	}
});

export const migrateSubscriptionRows = migrations.define({
	table: 'subscriptions',
	migrateOne: async (ctx, row) => {
		if (row.billingPeriodCheckId) {
			const check = await ctx.db.system.get('_scheduled_functions', row.billingPeriodCheckId);

			if (check?.state.kind === 'pending') await ctx.scheduler.cancel(check._id);
		}

		if (!row.dodoSubscriptionId) {
			if (row.tier && row.tier !== 'free') await moveGrants(ctx, row.userId);
			else await ctx.db.delete('subscriptions', row._id);

			return;
		}

		if (row.syncedAt !== undefined) return;

		await ctx.db.replace('subscriptions', row._id, {
			userId: row.userId,
			dodoSubscriptionId: row.dodoSubscriptionId,
			dodoProductId: row.dodoProductId,
			status: row.status,
			billingPeriodStart: row.billingPeriodStart,
			billingPeriodEnd: row.billingPeriodEnd,
			cancelAtNextBillingDate: row.cancelAtNextBillingDate,
			quotaResetAt: row.quotaResetAt,
			syncedAt: 0
		});
	}
});

export const clearSubscriptionReconciliations = deleteEveryRow('subscriptionReconciliations');

export const clearSupersededSubscriptions = deleteEveryRow('supersededSubscriptions');

export const clearCheckoutSessions = deleteEveryRow('billingCheckoutSessions');

export const clearCheckoutAttempts = deleteEveryRow('billingCheckoutAttempts');

export const clearPricingCache = deleteEveryRow('dodoPricingCache');

export const clearCommandSessions = deleteEveryRow('commandSessions');

// Each chunk holds up to 128 KiB, so the default 100-row batch nears the 16 MiB read limit.
export const clearCommandLogChunks = deleteEveryRow('commandLogChunks', 20);

export const clearHostedParseRequests = deleteEveryRow('hostedParseRequests');

export const clearWebRequests = deleteEveryRow('webRequests');

export const resyncDodoCustomers = migrations.define({
	table: 'users',
	customRange: (query) =>
		query.withIndex('by_dodoCustomerId', (index) => index.gte('dodoCustomerId', '')),
	migrateOne: async (ctx, user) => {
		if (!user.dodoCustomerId) return;

		await ctx.scheduler.runAfter(
			Math.floor(Math.random() * DODO_RESYNC_SPREAD_MS),
			internal.dodo.syncCustomer,
			{ dodoCustomerId: user.dodoCustomerId }
		);
	}
});

export const backfillThreadCompletionProviders = migrations.define({
	table: 'threadRecords',
	migrateOne: (_ctx, thread) => {
		if (thread.completionProvider === undefined)
			return { completionProvider: 'spikonado' as const };
	}
});

export const backfillRunCompletionProviders = migrations.define({
	table: 'runs',
	migrateOne: (_ctx, run) => {
		if (run.completionProvider === undefined) return { completionProvider: 'spikonado' as const };
	}
});

export const clearUsageLimitFailureKinds = migrations.define({
	table: 'runs',
	migrateOne: (_ctx, run) => {
		if (run.failureKind === 'usage_limit') return { failureKind: undefined };
	}
});

export const dropShareConversationContent = migrations.define({
	table: 'uiPreferences',
	migrateOne: (_ctx, preferences) => {
		if (preferences.shareConversationContent !== undefined) {
			return { shareConversationContent: undefined };
		}
	}
});

export const dropRestrictSubagentsToProvider = migrations.define({
	table: 'uiPreferences',
	migrateOne: (_ctx, preferences) => {
		if (preferences.restrictSubagentsToProvider !== undefined) {
			return { restrictSubagentsToProvider: undefined };
		}
	}
});

export const deleteToolImages = migrations.define({
	table: 'imageUploads',
	migrateOne: async (ctx, upload) => {
		if (upload.sha256 === undefined) return;

		// Released agents reuse a tool image's URL until their run ends.
		const thread = upload.threadId && (await ctx.db.get('threadRecords', upload.threadId));

		if (thread && !isRunFinalStatus(thread.status)) return;

		if (upload.storageDeletedAt === undefined) await ctx.storage.delete(upload.storageId);
		await ctx.db.delete('imageUploads', upload._id);
	}
});

// Jobs can near the 1 MiB document limit, so the default 100-row batch could pass the 16 MiB read limit.
export const stripTerminalJobPayloads = migrations.define({
	table: 'executorJobs',
	batchSize: 10,
	migrateOne: async (ctx, job) => {
		if (job.payload === undefined) return;

		if ((await getRunExecutionState(ctx.db, job.runId))?.terminalJobsReconciled !== true) return;

		return { payload: undefined, result: undefined };
	}
});

// Tool images carry a sha256; only user attachments moved to R2.
export const deleteAttachmentUploads = migrations.define({
	table: 'imageUploads',
	migrateOne: async (ctx, upload) => {
		if (upload.sha256 !== undefined) return;

		if (await ctx.db.system.get('_storage', upload.storageId)) {
			await ctx.storage.delete(upload.storageId);
		}

		await ctx.db.delete('imageUploads', upload._id);
	}
});

export const backfillTreeActivity = migrations.define({
	table: 'threadRecords',
	migrateOne: async (ctx, thread) => {
		if (thread.parentThreadId === undefined) return;

		const root = await findThreadRoot(ctx.db, thread);

		if (!root) return;

		const state = await hierarchyState(ctx.db, root._id);

		if (!state || (state.lastActivityAt ?? 0) >= thread.lastMessageAt) return;
		await ctx.db.patch('threadHierarchyStates', state._id, {
			lastActivityAt: thread.lastMessageAt
		});
	}
});

export const backfillInbox = migrations.define({
	table: 'threadRecords',
	migrateOne: async (ctx, thread) => {
		if (thread.parentThreadId !== undefined || thread.inbox !== undefined) return;

		return { inbox: await currentRootInbox(ctx.db, thread) };
	}
});

export const backfillWaitingDescendants = migrations.define({
	table: 'threadHierarchyStates',
	migrateOne: async (ctx, state) => {
		if (state.waitingDescendantCount !== undefined) return;

		const thread = await ctx.db.get('threadRecords', state.threadId);

		if (!thread) return;

		let waitingDescendantCount = 0;
		const parents = [thread._id];

		for (let parentId = parents.pop(); parentId; parentId = parents.pop()) {
			const children = ctx.db
				.query('threadRecords')
				.withIndex('by_userId_and_parentThreadId_and_lastMessageAt', (q) =>
					q.eq('userId', thread.userId).eq('parentThreadId', parentId)
				);

			for await (const child of children) {
				waitingDescendantCount += Number(await waitingForInput(ctx.db, child._id));
				parents.push(child._id);
			}
		}

		await ctx.db.patch('threadHierarchyStates', state._id, { waitingDescendantCount });

		if (thread.parentThreadId !== undefined) return;

		const inbox = await currentRootInbox(ctx.db, thread);

		if (inbox.state !== thread.inbox?.state)
			await ctx.db.patch('threadRecords', thread._id, { inbox });
	}
});

const LEGACY_REMOTE_PREFIX = 'remote:';

function userServers(ctx: MutationCtx, userId: string) {
	return ctx.db
		.query('mcpServers')
		.withIndex('by_userId_and_integrationId', (q) => q.eq('userId', userId))
		.collect();
}

/**
 * Older `add` calls allowed several rows per catalog entry, and new-format rows can be added before
 * this runs, so a taken ID falls back to `custom:<slug>`, then `custom:<slug>-<n>`. Rows of entries
 * that left the catalog become custom too.
 */
function prefixedServerId(servers: Doc<'mcpServers'>[], server: Doc<'mcpServers'>) {
	const others = servers.filter((other) => other._id !== server._id);

	const taken = new Set(
		others.flatMap(({ integrationId }) =>
			integrationId.includes(':') ? [integrationId] : [`${CUSTOM_PREFIX}${integrationId}`]
		)
	);

	const olderShare = others.some(
		(other) =>
			!other.integrationId.includes(':') &&
			other.catalogId === server.catalogId &&
			other._creationTime < server._creationTime
	);

	const builtIn = server.catalogId && builtInId({ id: server.catalogId });

	if (builtIn && remoteMcpIntegration(builtIn) && !olderShare && !taken.has(builtIn)) {
		return builtIn;
	}

	let id = `${CUSTOM_PREFIX}${server.integrationId}`;

	for (let n = 2; taken.has(id); n++) id = `${CUSTOM_PREFIX}${server.integrationId}-${n}`;

	return id;
}

async function movePreference(ctx: MutationCtx, userId: string, from: string, to: string) {
	const preference = await findPreference(ctx, userId, from);

	if (!preference) return;

	if (await findPreference(ctx, userId, to)) {
		await ctx.db.delete('integrationPreferences', preference._id);
	} else {
		await ctx.db.patch('integrationPreferences', preference._id, { id: to });
	}
}

function findPreference(ctx: MutationCtx, userId: string, id: string) {
	return ctx.db
		.query('integrationPreferences')
		.withIndex('by_userId_and_id', (q) => q.eq('userId', userId).eq('id', id))
		.unique();
}

export const prefixMcpServerIds = migrations.define({
	table: 'mcpServers',
	migrateOne: async (ctx, server) => {
		const { userId, integrationId: from } = server;

		if (from.includes(':')) return;
		const to = prefixedServerId(await userServers(ctx, userId), server);

		await movePreference(ctx, userId, `${LEGACY_REMOTE_PREFIX}${from}`, to);

		const policies = await ctx.db
			.query('mcpToolPolicies')
			.withIndex('by_userId_and_integrationId_and_tool', (q) =>
				q.eq('userId', userId).eq('integrationId', from)
			)
			.collect();

		for (const policy of policies) {
			await ctx.db.patch('mcpToolPolicies', policy._id, { integrationId: to });
		}

		await ctx.scheduler.runAfter(0, internal.mcpServers.moveCredentials, { userId, from, to });

		return {
			integrationId: to,
			catalogId: undefined,
			name: to.startsWith(BUILT_IN_PREFIX) ? undefined : server.name
		};
	}
});

/** Runs after `prefixMcpServerIds`, which moves every `remote:` preference that still has a server. */
export const prefixIntegrationPreferences = migrations.define({
	table: 'integrationPreferences',
	migrateOne: async (ctx, { _id, userId, id }) => {
		if ([BUILT_IN_PREFIX, CUSTOM_PREFIX].some((prefix) => id.startsWith(prefix))) {
			return;
		}

		if (id.startsWith(LEGACY_REMOTE_PREFIX)) {
			await ctx.db.delete('integrationPreferences', _id);

			return;
		}

		const builtIn = builtInId({ id });
		await movePreference(
			ctx,
			userId,
			id,
			builtInIntegration(builtIn) ? builtIn : `${CUSTOM_LOCAL_PREFIX}${id}`
		);
	}
});

export const run = migrations.runner([
	internal.migrations.backfillThreadServiceTier,
	internal.migrations.backfillRunServiceTier,
	internal.migrations.backfillToolInvocationIds,
	internal.migrations.backfillCompletionToolInvocationIds,
	internal.migrations.removeArtifactTypes,
	internal.migrations.splitArtifactContents,
	internal.migrations.moveTranscriptContext,
	internal.migrations.dropQuestionAnsweredAt,
	internal.migrations.migrateSubscriptionRows,
	internal.migrations.clearSubscriptionReconciliations,
	internal.migrations.clearSupersededSubscriptions,
	internal.migrations.clearCheckoutSessions,
	internal.migrations.clearCheckoutAttempts,
	internal.migrations.clearPricingCache,
	internal.migrations.clearCommandSessions,
	internal.migrations.clearCommandLogChunks,
	internal.migrations.clearHostedParseRequests,
	internal.migrations.clearWebRequests,
	internal.migrations.resyncDodoCustomers,
	internal.migrations.backfillThreadCompletionProviders,
	internal.migrations.backfillRunCompletionProviders,
	internal.migrations.clearUsageLimitFailureKinds,
	internal.migrations.dropShareConversationContent,
	internal.migrations.dropRestrictSubagentsToProvider,
	internal.migrations.stripTerminalJobPayloads,
	internal.migrations.deleteAttachmentUploads,
	internal.migrations.backfillTreeActivity,
	internal.migrations.prefixMcpServerIds,
	internal.migrations.prefixIntegrationPreferences,
	internal.migrations.backfillInbox,
	internal.migrations.backfillWaitingDescendants
]);
