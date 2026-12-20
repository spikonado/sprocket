import { v, type Infer } from 'convex/values';
import { regexes } from 'zod/mini';
import { internal } from '@convex/_generated/api';
import { internalMutation, mutation, type MutationCtx } from '@convex/_generated/server';
import { posthog } from '@convex/lib/analytics';
import { runStartedAt } from '@convex/lib/runs';
import { isRunFinalStatus, vAnalyticsClient } from '@convex/lib/validators';

const QUIET_MS = 15 * 60_000;
const MAX_AGE_MS = 3 * 60 * 60_000;
const MAX_ROOTS = 32;
const MAX_RUNS = 64;

async function onboardingOutcome(ctx: MutationCtx, subject: string) {
	const roots = await ctx.db
		.query('threadRecords')
		.withIndex('by_userId_parentThreadId', (q) =>
			q.eq('userId', subject).eq('parentThreadId', undefined)
		)
		.take(MAX_ROOTS + 1);

	// A partial history could hide an active run or an unresolved failure.
	if (roots.length > MAX_ROOTS) return null;

	let remaining = MAX_RUNS;
	let firstCompletion = Infinity;
	let lastPrompt = -Infinity;
	let blocked = false;

	for (const root of roots) {
		const runs = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', root._id))
			.take(remaining + 1);

		remaining -= runs.length;

		if (remaining < 0 || !runs.length) return null;

		let unresolved = false;

		for (const run of runs) {
			if (run.userId !== subject) return null;

			if (!isRunFinalStatus(run.status)) return 'defer';

			if (run.completedAt === undefined || run.completedAt < runStartedAt(run)) return null;

			if (Date.now() - run.completedAt < QUIET_MS) return 'defer';

			// Only a completion in this thread clears a failure. Cancellation is neutral.
			if (run.status === 'failed') unresolved = true;

			if (run.status === 'completed') {
				unresolved = false;
				firstCompletion = Math.min(firstCompletion, run.completedAt);

				// Automatic recovery also creates runs. It isn't a new user prompt.
				if (!run.continuationOfRunId) lastPrompt = Math.max(lastPrompt, runStartedAt(run));
			}
		}

		blocked ||= unresolved;
	}

	if (blocked) return 'blocked';

	return lastPrompt > firstCompletion ? 'engaged' : 'unknown';
}

export const assessOnboarding = internalMutation({
	args: { userId: v.id('users') },
	returns: v.null(),
	handler: async (ctx, { userId }) => {
		const user = await ctx.db.get('users', userId);

		if (!user || Date.now() - user._creationTime > MAX_AGE_MS) return null;

		const outcome = await onboardingOutcome(ctx, user.subject);

		if (!outcome) return null;

		if (outcome === 'defer') {
			if (Date.now() + QUIET_MS <= user._creationTime + MAX_AGE_MS) {
				await ctx.scheduler.runAfter(QUIET_MS, internal.acquisition.assessOnboarding, { userId });
			}

			return null;
		}

		await posthog.capture(ctx, {
			distinctId: user.subject,
			event: 'onboarding_assessed',
			properties: { outcome }
		});

		return null;
	}
});

const HANDOFF_LIFETIME_MS = 5 * 60_000;

export const vSignup = v.object({
	token: v.string(),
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
	if (!regexes.uuid4.test(signup.token)) return;
	const hash = await tokenHash(signup.token);

	if (await handoffByHash(ctx, hash)) return;

	const id = await ctx.db.insert('signupHandoffs', {
		tokenHash: hash,
		userId: subject,
		client: signup.client
	});

	// Allow a full handoff window for retries started just before the 30-minute cookie expires.
	const retention = 30 * 60_000 + HANDOFF_LIFETIME_MS;
	await ctx.scheduler.runAfter(retention, internal.acquisition.expire, { id });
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
