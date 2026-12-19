import type {
	GenericActionCtx,
	GenericMutationCtx,
	GenericQueryCtx,
	UserIdentity
} from 'convex/server';
import type { DataModel } from '@convex/_generated/dataModel';
import type { Infer } from 'convex/values';
import { registerSignup, type vSignup } from '@convex/acquisition';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { withRunExecution, type ExecutionRun } from '@convex/lib/runExecution';
import { posthog } from '@convex/lib/analytics';

export async function getUserId(
	ctx: GenericActionCtx<DataModel> | GenericMutationCtx<DataModel> | GenericQueryCtx<DataModel>
): Promise<string> {
	const identity: UserIdentity | null = await ctx.auth.getUserIdentity();

	if (!identity) {
		throw new Error('Authentication required.');
	}

	return identity.subject;
}

export async function requireIdentity(
	ctx: GenericActionCtx<DataModel> | GenericMutationCtx<DataModel> | GenericQueryCtx<DataModel>
): Promise<UserIdentity> {
	const identity: UserIdentity | null = await ctx.auth.getUserIdentity();

	if (!identity) {
		throw new Error('Authentication required.');
	}

	return identity;
}

export async function getUserBySubject(
	db: GenericQueryCtx<DataModel>['db'],
	subject: string
): Promise<Doc<'users'> | null> {
	return await db
		.query('users')
		.withIndex('by_subject', (query) => query.eq('subject', subject))
		.unique();
}

export async function ensureCurrentUser(
	ctx: GenericMutationCtx<DataModel>,
	signup?: Infer<typeof vSignup>
): Promise<Doc<'users'>> {
	const identity = await requireIdentity(ctx);
	const email = identity.email!;
	const existing = await getUserBySubject(ctx.db, identity.subject);

	if (existing) {
		if (email === existing.email) return existing;
		await ctx.db.patch('users', existing._id, { email });

		return { ...existing, email };
	}

	const newUser = {
		subject: identity.subject,
		tokenIdentifier: identity.tokenIdentifier,
		email
	};

	const id = await ctx.db.insert('users', newUser);
	const created = await ctx.db.get('users', id);

	if (!created) throw new Error('Failed to create the user record.');

	if (signup) await registerSignup(ctx, identity.subject, signup);

	await posthog.capture(ctx, {
		distinctId: identity.subject,
		event: 'user_signed_up',
		properties: {
			$set: { email, plan_tier: 'free', subscription_status: 'none' },
			$set_once: { signed_up_at: new Date().toISOString() }
		}
	});

	return created;
}

export async function requireOwner<T extends { userId: string }>(
	ctx: GenericActionCtx<DataModel> | GenericMutationCtx<DataModel> | GenericQueryCtx<DataModel>,
	doc: T | null
): Promise<T> {
	if (!doc) {
		throw new Error('Not found.');
	}

	const identity = await requireIdentity(ctx);

	if (doc.userId !== identity.subject) {
		throw new Error('Not found.');
	}

	return doc;
}

async function hashExecutionSecret(secret: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));

	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(left: string, right: string): boolean {
	let difference = left.length ^ right.length;
	const length = Math.max(left.length, right.length);

	for (let index = 0; index < length; index += 1) {
		difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
	}

	return difference === 0;
}

export async function executionSecretHash(secret: string): Promise<string> {
	if (!secret.trim()) throw new Error('Execution secret cannot be empty.');

	return await hashExecutionSecret(secret);
}

export async function getExecutionRun(
	ctx: GenericMutationCtx<DataModel> | GenericQueryCtx<DataModel>,
	runId: Id<'runs'>,
	executionSecret: string
): Promise<ExecutionRun> {
	return await withRunExecution(ctx.db, await getExecutionRunRecord(ctx, runId, executionSecret));
}

export async function getExecutionRunRecord(
	ctx: GenericMutationCtx<DataModel> | GenericQueryCtx<DataModel>,
	runId: Id<'runs'>,
	executionSecret: string
): Promise<Doc<'runs'>> {
	const run = await ctx.db.get('runs', runId);

	if (!run) throw new Error('Run not found.');
	const candidateHash = await hashExecutionSecret(executionSecret);

	if (!constantTimeEqual(candidateHash, run.executionSecretHash)) throw new Error('Run not found.');

	return run;
}
