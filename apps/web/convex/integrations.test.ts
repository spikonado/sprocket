import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { initConvexTest } from './test.setup';

describe('integration account preferences', () => {
	it('shares changes across sessions and isolates accounts', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice', tokenIdentifier: 'alice-session-one' });
		const otherSession = t.withIdentity({ subject: 'alice', tokenIdentifier: 'alice-session-two' });
		const bob = t.withIdentity({ subject: 'bob' });
		expect(await alice.query(api.integrations.listMine, {})).toEqual([]);

		await alice.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		expect(await otherSession.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: true }
		]);
		expect(await bob.query(api.integrations.listMine, {})).toEqual([]);

		await otherSession.mutation(api.integrations.setEnabled, { id: 'github', enabled: false });
		await bob.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		expect(await alice.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: false }
		]);
		expect(await bob.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: true }
		]);
	});

	it('requires authentication for every public operation', async () => {
		const t = initConvexTest();
		await expect(t.query(api.integrations.listMine, {})).rejects.toThrow('Authentication required');
		await expect(
			t.mutation(api.integrations.setEnabled, { id: 'github', enabled: true })
		).rejects.toThrow('Authentication required');
	});
});
