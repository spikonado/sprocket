import { expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { initConvexTest } from './test.setup';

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
