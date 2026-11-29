import { v } from 'convex/values';
import { mutation, query, type MutationCtx } from '@convex/_generated/server';
import { getUserId } from '@convex/lib/auth';
import schema from '@convex/schema';

const vPreference = schema.tables.integrationPreferences.validator.pick('id', 'enabled');

export const listMine = query({
	args: {},
	returns: v.array(vPreference),
	handler: async (ctx) => {
		const userId = await getUserId(ctx);

		const preferences = await ctx.db
			.query('integrationPreferences')
			.withIndex('by_userId_and_id', (q) => q.eq('userId', userId))
			.collect();

		return preferences.map(({ id, enabled }) => ({ id, enabled }));
	}
});

export async function setIntegrationEnabled(
	ctx: MutationCtx,
	userId: string,
	id: string,
	enabled: boolean
) {
	const preference = await ctx.db
		.query('integrationPreferences')
		.withIndex('by_userId_and_id', (q) => q.eq('userId', userId).eq('id', id))
		.unique();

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
