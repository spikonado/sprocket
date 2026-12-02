import { mutation, query, type MutationCtx } from '@convex/_generated/server';
import type { WithoutSystemFields } from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from '@convex/_generated/dataModel';
import { getUserId } from '@convex/lib/auth';
import { posthog } from '@convex/lib/analytics';
import { getUiPreferences } from '@convex/lib/uiPreferences';
import {
	assertValidProviderOrder,
	builtInProvider,
	enabledProviders,
	releasedClientProviders,
	resolveProviderOrder,
	vProviderOrderEntry,
	withoutProvider,
	withProviderEnabled
} from '@convex/lib/providerOrder';
import { vCompletionProvider } from '@convex/lib/validators';
import schema from '@convex/schema';

const vTheme = v.union(v.literal('light'), v.literal('dark'));

async function savePreferences(
	ctx: MutationCtx,
	changes: Partial<Omit<WithoutSystemFields<Doc<'uiPreferences'>>, 'userId'>>
) {
	const userId = await getUserId(ctx);
	const existing = await getUiPreferences(ctx.db, userId);

	if (existing) {
		await ctx.db.patch('uiPreferences', existing._id, changes);

		return existing._id;
	}

	return await ctx.db.insert('uiPreferences', { userId, theme: 'light', ...changes });
}

export const setAutomaticAgentContinuation = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { automaticAgentContinuation: args.enabled });

		return null;
	}
});

export const setAutomaticThreadTitles = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { automaticThreadTitles: args.enabled });

		return null;
	}
});

export const setSettleMergedThreads = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { settleMergedThreads: args.enabled });

		return null;
	}
});

export const setProviderOrder = mutation({
	args: { providerOrder: v.array(vProviderOrderEntry) },
	returns: v.null(),
	handler: async (ctx, args) => {
		assertValidProviderOrder(args.providerOrder);
		await savePreferences(ctx, { providerOrder: args.providerOrder });

		return null;
	}
});

export const enableProvider = mutation({
	args: { provider: vCompletionProvider },
	returns: v.null(),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const preferences = await getUiPreferences(ctx.db, userId);

		const nextOrder = withProviderEnabled(
			resolveProviderOrder(preferences?.providerOrder),
			args.provider
		);

		await savePreferences(ctx, {
			providerOrder: nextOrder
		});

		if (args.provider !== builtInProvider) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'provider_connected',
				properties: {
					provider: args.provider,
					$set: { has_byok: true }
				}
			});
		}

		return null;
	}
});

export const removeProvider = mutation({
	args: { provider: vCompletionProvider },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (args.provider === builtInProvider) throw new Error('Spikonado cannot be removed.');
		const userId = await getUserId(ctx);
		const preferences = await getUiPreferences(ctx.db, userId);

		const nextOrder = withoutProvider(
			resolveProviderOrder(preferences?.providerOrder),
			args.provider
		);

		await savePreferences(ctx, {
			providerOrder: nextOrder
		});

		const hasByok = nextOrder.some((entry) => entry.provider !== builtInProvider);
		await posthog.capture(ctx, {
			distinctId: userId,
			event: 'provider_disconnected',
			properties: {
				provider: args.provider,
				$set: { has_byok: hasByok }
			}
		});

		return null;
	}
});

export const setRestrictSubagentsToProvider = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { restrictSubagentsToProvider: args.enabled });

		return null;
	}
});

export const setRestrictSubagentsToParentModel = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { restrictSubagentsToParentModel: args.enabled });

		return null;
	}
});

export const getMine = query({
	args: {},
	returns: v.union(schema.doc('uiPreferences'), schema.tables.uiPreferences.validator.partial()),
	handler: async (ctx): Promise<Partial<Doc<'uiPreferences'>>> => {
		const preferences = await getUiPreferences(ctx.db, await getUserId(ctx));

		return { ...preferences, shareConversationContent: false };
	}
});

export const getMyProviderOrder = query({
	args: {},
	returns: v.array(vProviderOrderEntry),
	handler: async (ctx) => {
		const preferences = await getUiPreferences(ctx.db, await getUserId(ctx));

		return resolveProviderOrder(preferences?.providerOrder);
	}
});

export const getMyEnabledProviders = query({
	args: { knownProviders: v.optional(v.array(vCompletionProvider)) },
	returns: v.array(vCompletionProvider),
	handler: async (ctx, args) => {
		const preferences = await getUiPreferences(ctx.db, await getUserId(ctx));

		return enabledProviders(
			preferences?.providerOrder,
			args.knownProviders ?? releasedClientProviders
		);
	}
});

export const setShareConversationContent = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: () => null
});

export const setCoAuthorCommits = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { coAuthorCommits: args.enabled });

		return null;
	}
});

export const setAutoPullCheckouts = mutation({
	args: { enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		await savePreferences(ctx, { autoPullCheckouts: args.enabled });

		return null;
	}
});

export const setTheme = mutation({
	args: {
		theme: vTheme
	},
	returns: v.union(schema.doc('uiPreferences'), v.null()),
	handler: async (ctx, args) => {
		const id = await savePreferences(ctx, { theme: args.theme });

		return await ctx.db.get('uiPreferences', id);
	}
});
