import { ConvexError } from 'convex/values';
import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import { sha256Hex } from '@convex/lib/auth';
import { modelGatewayTokenSecret } from '@convex/lib/gatewayFetch';
import { API_KEY_PREFIX } from '@convex/lib/gatewayProtocol';
import {
	gatewayTokenExpiresAt,
	mintGatewayToken,
	verifyGatewayToken
} from '@convex/lib/gatewayToken';
import { gatewayQuotaStatus } from '@convex/lib/quota';

function invalidCredential(message: string) {
	return new ConvexError({ code: 'INVALID_CREDENTIAL', message });
}

export async function userForToken(token: string): Promise<string> {
	const secret = modelGatewayTokenSecret();

	try {
		return (await verifyGatewayToken(secret, token)).userId;
	} catch (error) {
		throw invalidCredential(error instanceof Error ? error.message : 'Invalid gateway token.');
	}
}

export async function userForCredential(ctx: QueryCtx, credential: string): Promise<string> {
	if (credential.startsWith(API_KEY_PREFIX)) {
		const hash = await sha256Hex(credential);

		const key = await ctx.db
			.query('apiKeys')
			.withIndex('by_hash', (q) => q.eq('hash', hash))
			.unique();

		if (!key || key.revokedAt !== undefined) {
			throw invalidCredential('Invalid API key.');
		}

		return key.userId;
	}

	return await userForToken(credential);
}

export async function issueGatewayCredentialFor(ctx: MutationCtx, userId: string) {
	const quota = await gatewayQuotaStatus(ctx, userId);

	if (quota.exhausted) {
		throw new ConvexError({ code: 'USAGE_LIMIT_REACHED', message: quota.message });
	}

	const expiresAt = gatewayTokenExpiresAt();
	const token = await mintGatewayToken(modelGatewayTokenSecret(), { v: 1, userId, exp: expiresAt });

	return { token, expiresAt };
}
