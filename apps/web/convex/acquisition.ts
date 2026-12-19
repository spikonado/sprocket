import { v, type Infer } from 'convex/values';
import { regexes } from 'zod/mini';
import { internal } from '@convex/_generated/api';
import { internalMutation, mutation, type MutationCtx } from '@convex/_generated/server';
import { posthog } from '@convex/lib/analytics';
import { vAnalyticsClient } from '@convex/lib/validators';

const HANDOFF_LIFETIME_MS = 5 * 60_000;

export const vSignup = v.object({
	token: v.string(),
	expectedSubject: v.string(),
	client: vAnalyticsClient
});

export type Signup = Infer<typeof vSignup>;

function tokenHash(token: string) {
	return crypto.subtle.digest('SHA-256', new TextEncoder().encode(token.toLowerCase()));
}

function handoffByHash(ctx: MutationCtx, hash: ArrayBuffer) {
	return ctx.db
		.query('signupHandoffs')
		.withIndex('by_tokenHash', (q) => q.eq('tokenHash', hash))
		.unique();
}

export async function registerSignup(ctx: MutationCtx, subject: string, signup: Signup) {
	if (signup.expectedSubject !== subject || !regexes.uuid4.test(signup.token)) return;
	const hash = await tokenHash(signup.token);

	if (await handoffByHash(ctx, hash)) return;

	const id = await ctx.db.insert('signupHandoffs', {
		tokenHash: hash,
		userId: subject,
		client: signup.client
	});

	// Retain replay protection until the site's acquisition cookie has expired.
	await ctx.scheduler.runAfter(30 * 60_000, internal.acquisition.expire, { id });
}

export const expire = internalMutation({
	args: { id: v.id('signupHandoffs') },
	returns: v.null(),
	handler: async (ctx, { id }) => {
		await ctx.db.delete('signupHandoffs', id);

		return null;
	}
});

// The browser can arrive before the app registers the signup. Only a missing handoff needs a retry.
export const redeem = mutation({
	args: { token: v.string(), acquisitionId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		if (!regexes.uuid4.test(args.token) || !regexes.uuid4.test(args.acquisitionId)) return false;
		const signup = await handoffByHash(ctx, await tokenHash(args.token));

		if (!signup) return false;

		if (signup.acquisitionId || Date.now() - signup._creationTime >= HANDOFF_LIFETIME_MS) {
			return true;
		}

		const acquisitionId = args.acquisitionId.toLowerCase();

		const claimed = await ctx.db
			.query('signupHandoffs')
			.withIndex('by_acquisitionId', (q) => q.eq('acquisitionId', acquisitionId))
			.unique();

		if (claimed) return true;

		await ctx.db.patch('signupHandoffs', signup._id, { acquisitionId });
		await posthog.capture(ctx, {
			distinctId: signup.userId,
			event: 'signup_attributed',
			properties: { acquisition_id: acquisitionId, client: signup.client }
		});

		return true;
	}
});
