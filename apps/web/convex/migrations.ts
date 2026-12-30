import { Migrations } from '@convex-dev/migrations';
import { components, internal } from '@convex/_generated/api';
import { internalMutation } from '@convex/_generated/server';
import type { MutationCtx } from '@convex/_generated/server';
import type { Doc, TableNames } from '@convex/_generated/dataModel';
import { requestedServiceTier } from '@convex/lib/serviceTier';
import { currentRootInbox } from '@convex/lib/threadHierarchy';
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

function deleteEveryRow(table: TableNames, batchSize?: number) {
	return migrations.define({
		table,
		batchSize,
		migrateOne: async (ctx, row) => {
			await ctx.db.delete(table, row._id);
		}
	});
}

// Run only after released registry subscribers have aged out and their API shim is removed.
export const clearArtifactRegistries = deleteEveryRow('artifactRegistries');

export const clearCreditPacks = deleteEveryRow('creditPacks');

export const clearStorageUsage = deleteEveryRow('storageUsage');

export const dropTierStorageBytes = migrations.define({
	table: 'tiers',
	migrateOne: (_ctx, tier) => {
		if (tier.storageBytes !== undefined) return { storageBytes: undefined };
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

export const backfillInbox = migrations.define({
	table: 'threadRecords',
	migrateOne: async (ctx, thread) => {
		if (thread.parentThreadId !== undefined || thread.inbox !== undefined) return;

		return { inbox: await currentRootInbox(ctx.db, thread) };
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
	internal.migrations.dropShareConversationContent,
	internal.migrations.dropRestrictSubagentsToProvider,
	internal.migrations.prefixMcpServerIds,
	internal.migrations.prefixIntegrationPreferences,
	internal.migrations.backfillInbox,
	internal.migrations.clearCreditPacks,
	internal.migrations.clearStorageUsage,
	internal.migrations.dropTierStorageBytes
]);
