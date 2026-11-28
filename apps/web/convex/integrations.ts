import { v } from 'convex/values';
import { mutation, query, type MutationCtx, type QueryCtx } from '@convex/_generated/server';
import { getUserId } from '@convex/lib/auth';
import schema from '@convex/schema';

const vPreference = schema.tables.integrationPreferences.validator.pick('id', 'enabled');

async function hasAdopted(ctx: QueryCtx, userId: string) {
	const adoption = await ctx.db
		.query('integrationAdoptions')
		.withIndex('by_userId', (q) => q.eq('userId', userId))
		.unique();

	return adoption !== null;
}

async function listPreferences(ctx: QueryCtx, userId: string) {
	const preferences = await ctx.db
		.query('integrationPreferences')
		.withIndex('by_userId_and_id', (q) => q.eq('userId', userId))
		.collect();

	return preferences.map(({ id, enabled }) => ({ id, enabled }));
}

function getPreference(ctx: QueryCtx, userId: string, id: string) {
	return ctx.db
		.query('integrationPreferences')
		.withIndex('by_userId_and_id', (q) => q.eq('userId', userId).eq('id', id))
		.unique();
}

export const listMine = query({
	args: {},
	returns: v.array(vPreference),
	handler: async (ctx) => await listPreferences(ctx, await getUserId(ctx))
});

export const isAdopted = query({
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => await hasAdopted(ctx, await getUserId(ctx))
});

export const adopt = mutation({
	args: { entries: v.array(vPreference) },
	returns: v.array(vPreference),
	handler: async (ctx, { entries }) => {
		const userId = await getUserId(ctx);

		if (!(await hasAdopted(ctx, userId))) {
			for (const entry of entries) {
				if (!(await getPreference(ctx, userId, entry.id))) {
					await ctx.db.insert('integrationPreferences', { userId, ...entry });
				}
			}

			await ctx.db.insert('integrationAdoptions', { userId });
		}

		return await listPreferences(ctx, userId);
	}
});

export async function setIntegrationEnabled(
	ctx: MutationCtx,
	userId: string,
	id: string,
	enabled: boolean
) {
	const preference = await getPreference(ctx, userId, id);

	if (preference) {
		await ctx.db.patch('integrationPreferences', preference._id, { enabled });
	} else {
		await ctx.db.insert('integrationPreferences', { userId, id, enabled });
	}
}

export const setEnabled = mutation({
	args: vPreference.fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		await setIntegrationEnabled(ctx, await getUserId(ctx), args.id, args.enabled);

		return null;
	}
});
