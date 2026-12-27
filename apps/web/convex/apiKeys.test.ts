import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { initConvexTest, seedTiers, tickPastLastCommit } from './test.setup';

const HOUR_MS = 60 * 60 * 1000;

afterEach(() => vi.useRealTimers());

it('lets only the owner list and revoke a key and never stores its secret', async () => {
	const t = initConvexTest();
	const alice = t.withIdentity({ subject: 'user_alice' });
	const bob = t.withIdentity({ subject: 'user_bob' });
	const { id, secret } = await alice.mutation(api.apiKeys.create, { name: ' Laptop ' });

	const listed = await alice.query(api.apiKeys.list, {});
	expect(listed).toMatchObject([{ id, name: 'Laptop' }]);
	expect(secret.startsWith(listed[0]!.displayPrefix)).toBe(true);
	expect(JSON.stringify(listed)).not.toContain(secret);
	const stored = await t.run((ctx) => ctx.db.get('apiKeys', id));
	expect(JSON.stringify(stored)).not.toContain(secret);

	expect(await bob.query(api.apiKeys.list, {})).toEqual([]);
	await expect(bob.mutation(api.apiKeys.revoke, { id })).rejects.toThrow('Not found.');

	await alice.mutation(api.apiKeys.revoke, { id });
	expect(await alice.query(api.apiKeys.list, {})).toEqual([]);
});

it('rejects a revoked key immediately for authorization and after 24 hours for debits', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
	const t = initConvexTest();
	await seedTiers(t);
	const alice = t.withIdentity({ subject: 'user_alice' });
	const { id, secret } = await alice.mutation(api.apiKeys.create, { name: 'Server' });

	expect(await t.mutation(api.gateway.authorize, { credential: secret })).toEqual({
		userId: 'user_alice',
		tier: 'free',
		exhausted: false
	});
	await expect(
		t.mutation(api.gateway.authorize, { credential: `${secret}x` })
	).rejects.toMatchObject({ data: { code: 'INVALID_CREDENTIAL' } });

	tickPastLastCommit();
	const revokedAt = Date.now();
	await alice.mutation(api.apiKeys.revoke, { id });
	await expect(t.mutation(api.gateway.authorize, { credential: secret })).rejects.toMatchObject({
		data: { code: 'INVALID_CREDENTIAL' }
	});

	vi.setSystemTime(revokedAt + HOUR_MS);
	await alice.mutation(api.apiKeys.revoke, { id });
	vi.setSystemTime(revokedAt + 24 * HOUR_MS - 1);
	const debit = { token: secret, units: 12, requestId: 'request-1' };
	await t.mutation(api.gateway.consumeQuota, debit);
	await t.mutation(api.gateway.consumeQuota, debit);

	vi.setSystemTime(revokedAt + 24 * HOUR_MS);
	await expect(
		t.mutation(api.gateway.consumeQuota, { ...debit, requestId: 'request-2' })
	).rejects.toMatchObject({ data: { code: 'INVALID_CREDENTIAL' } });

	const usage = await alice.query(api.usage.getMyUsage, { now: Date.now() });
	expect(usage.meters[0]?.used).toBe(12);
});
