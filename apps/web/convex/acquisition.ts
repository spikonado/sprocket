import { v, type Infer } from 'convex/values';
import { internal } from '@convex/_generated/api';
import { internalMutation, mutation, type MutationCtx } from '@convex/_generated/server';
import { posthog } from '@convex/lib/analytics';
import { vAnalyticsClient } from '@convex/lib/validators';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const handoffLifetime = 5 * 60_000;

export const vSignup = v.object({
	token: v.string(),
	expectedSubject: v.string(),
	client: vAnalyticsClient
});

async function tokenHash(token: string) {
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));

	return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function registerSignup(
	ctx: MutationCtx,
	subject: string,
	signup: Infer<typeof vSignup>
) {
	if (signup.expectedSubject !== subject || !uuid.test(signup.token)) return;
	const hash = await tokenHash(signup.token);

	const existing = await ctx.db
		.query('signupHandoffs')
		.withIndex('by_tokenHash', (q) => q.eq('tokenHash', hash))
		.unique();

	if (existing) return;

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

// The anonymous browser can only redeem an existing capability. It cannot create
// records, choose a user, or learn anything about the account.
export const redeem = mutation({
	args: { token: v.string(), acquisitionId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, { token, acquisitionId }) => {
		if (!uuid.test(token) || !uuid.test(acquisitionId)) return false;
		const hash = await tokenHash(token);

		const signup = await ctx.db
			.query('signupHandoffs')
			.withIndex('by_tokenHash', (q) => q.eq('tokenHash', hash))
			.unique();

		if (!signup) return false;

		if (signup.acquisitionId || Date.now() >= signup._creationTime + handoffLifetime) return true;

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
