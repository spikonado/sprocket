import { ConvexError } from 'convex/values';
import type { MutationCtx } from '@convex/_generated/server';
import { modelGatewayTokenSecret } from '@convex/lib/gatewayFetch';
import { gatewayTokenExpiresAt, mintGatewayToken } from '@convex/lib/gatewayToken';
import { gatewayQuotaStatus } from '@convex/lib/quota';

export async function issueGatewayCredentialFor(ctx: MutationCtx, userId: string) {
	const quota = await gatewayQuotaStatus(ctx, userId);

	if (quota.exhausted) {
		throw new ConvexError({ code: 'USAGE_LIMIT_REACHED', message: quota.message });
	}

	const expiresAt = gatewayTokenExpiresAt();
	const token = await mintGatewayToken(modelGatewayTokenSecret(), { v: 1, userId, exp: expiresAt });

	return { token, expiresAt };
}
