import { ConvexError, v } from 'convex/values';
import { mutation, query, type QueryCtx } from '@convex/_generated/server';
import { getUserId, requireOwner, sha256Hex } from '@convex/lib/auth';
import { API_KEY_PREFIX } from '@convex/lib/gatewayProtocol';
import { bytesToBase64Url } from '@convex/lib/gatewayToken';

const MAX_ACTIVE_KEYS = 50;

const MAX_NAME_LENGTH = 80;

async function activeKeys(ctx: QueryCtx, userId: string) {
	return await ctx.db
		.query('apiKeys')
		.withIndex('by_userId_and_revokedAt', (q) => q.eq('userId', userId).eq('revokedAt', undefined))
		.order('desc')
		.take(MAX_ACTIVE_KEYS);
}

export const create = mutation({
	args: { name: v.string() },
	returns: v.object({ id: v.id('apiKeys'), secret: v.string() }),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const name = args.name.trim();

		if (!name || name.length > MAX_NAME_LENGTH) {
			throw new ConvexError(`Enter a name of at most ${MAX_NAME_LENGTH} characters.`);
		}

		if ((await activeKeys(ctx, userId)).length >= MAX_ACTIVE_KEYS) {
			throw new ConvexError(
				`You have ${MAX_ACTIVE_KEYS} active API keys. Revoke one to create another.`
			);
		}

		const random = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
		const secret = API_KEY_PREFIX + random;

		const id = await ctx.db.insert('apiKeys', {
			userId,
			name,
			hash: await sha256Hex(secret),
			displayPrefix: API_KEY_PREFIX + random.slice(0, 8)
		});

		return { id, secret };
	}
});

export const list = query({
	args: {},
	returns: v.array(
		v.object({
			id: v.id('apiKeys'),
			name: v.string(),
			displayPrefix: v.string(),
			createdAt: v.number()
		})
	),
	handler: async (ctx) => {
		const keys = await activeKeys(ctx, await getUserId(ctx));

		return keys.map((key) => ({
			id: key._id,
			name: key.name,
			displayPrefix: key.displayPrefix,
			createdAt: key._creationTime
		}));
	}
});

export const revoke = mutation({
	args: { id: v.id('apiKeys') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const key = await requireOwner(ctx, await ctx.db.get('apiKeys', args.id));

		if (key.revokedAt === undefined) {
			await ctx.db.patch('apiKeys', key._id, { revokedAt: Date.now() });
		}

		return null;
	}
});
