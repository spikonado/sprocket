import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { initConvexTest } from './test.setup';

describe('integration account preferences', () => {
	it('seeds missing preferences while preserving explicit settings made before adoption', async () => {
		const alice = initConvexTest().withIdentity({ subject: 'alice' });
		expect(await alice.query(api.integrations.listMine, {})).toEqual([]);
		expect(await alice.query(api.integrations.isAdopted, {})).toBe(false);

		await alice.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		await alice.mutation(api.integrations.setEnabled, { id: 'github', enabled: false });
		await alice.mutation(api.integrations.setEnabled, { id: 'kicad', enabled: true });
		expect(await alice.query(api.integrations.isAdopted, {})).toBe(false);

		const preferences = [
			{ id: 'github', enabled: false },
			{ id: 'kicad', enabled: true },
			{ id: 'mcp:linear', enabled: true },
			{ id: 'vercel', enabled: false }
		];

		expect(
			await alice.mutation(api.integrations.adopt, {
				entries: [
					{ id: 'github', enabled: true },
					{ id: 'mcp:linear', enabled: true },
					{ id: 'vercel', enabled: false }
				]
			})
		).toEqual(preferences);
		expect(await alice.query(api.integrations.listMine, {})).toEqual(preferences);
		expect(await alice.query(api.integrations.isAdopted, {})).toBe(true);
	});

	it('keeps setters authoritative after adoption and ignores later machines', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		const otherMachine = t.withIdentity({ subject: 'alice' });
		await alice.mutation(api.integrations.adopt, {
			entries: [{ id: 'github', enabled: false }]
		});
		await otherMachine.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		await otherMachine.mutation(api.integrations.setEnabled, { id: 'mcp:linear', enabled: false });
		await alice.mutation(api.integrations.setEnabled, { id: 'mcp:linear', enabled: true });

		const preferences = [
			{ id: 'github', enabled: true },
			{ id: 'mcp:linear', enabled: true }
		];

		expect(
			await otherMachine.mutation(api.integrations.adopt, {
				entries: [
					{ id: 'github', enabled: false },
					{ id: 'mcp:linear', enabled: false },
					{ id: 'vercel', enabled: true }
				]
			})
		).toEqual(preferences);
		expect(await alice.query(api.integrations.listMine, {})).toEqual(preferences);
	});

	it('records empty adoption so another machine cannot seed its preferences', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		const otherMachine = t.withIdentity({ subject: 'alice' });
		expect(await alice.mutation(api.integrations.adopt, { entries: [] })).toEqual([]);
		expect(await otherMachine.query(api.integrations.isAdopted, {})).toBe(true);
		expect(
			await otherMachine.mutation(api.integrations.adopt, {
				entries: [{ id: 'github', enabled: true }]
			})
		).toEqual([]);

		await otherMachine.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		expect(await alice.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: true }
		]);
	});

	it('shares preferences across sessions and isolates adoption and setters by account', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice', tokenIdentifier: 'alice-session-one' });
		const otherSession = t.withIdentity({ subject: 'alice', tokenIdentifier: 'alice-session-two' });
		const bob = t.withIdentity({ subject: 'bob' });
		await alice.mutation(api.integrations.adopt, {
			entries: [{ id: 'github', enabled: true }]
		});
		expect(await otherSession.query(api.integrations.isAdopted, {})).toBe(true);
		expect(await otherSession.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: true }
		]);
		expect(await bob.query(api.integrations.isAdopted, {})).toBe(false);
		expect(await bob.query(api.integrations.listMine, {})).toEqual([]);

		await bob.mutation(api.integrations.adopt, {
			entries: [{ id: 'github', enabled: false }]
		});
		await otherSession.mutation(api.integrations.setEnabled, { id: 'github', enabled: false });
		await bob.mutation(api.integrations.setEnabled, { id: 'github', enabled: true });
		expect(await alice.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: false }
		]);
		expect(await bob.query(api.integrations.listMine, {})).toEqual([
			{ id: 'github', enabled: true }
		]);
	});

	it('lets only one of two concurrent first machines seed the account', async () => {
		const t = initConvexTest();
		const firstMachine = t.withIdentity({ subject: 'alice' });
		const secondMachine = t.withIdentity({ subject: 'alice' });

		const firstEntries = [
			{ id: 'github', enabled: true },
			{ id: 'kicad', enabled: false }
		];

		const secondEntries = [
			{ id: 'github', enabled: false },
			{ id: 'vercel', enabled: true }
		];

		const [firstResult, secondResult] = await Promise.all([
			firstMachine.mutation(api.integrations.adopt, { entries: firstEntries }),
			secondMachine.mutation(api.integrations.adopt, { entries: secondEntries })
		]);

		expect(firstResult).toEqual(secondResult);
		expect([firstEntries, secondEntries]).toContainEqual(firstResult);
		expect(await firstMachine.query(api.integrations.listMine, {})).toEqual(firstResult);

		expect(await secondMachine.query(api.integrations.isAdopted, {})).toBe(true);
	});

	it('requires authentication for every public operation', async () => {
		const t = initConvexTest();
		await expect(t.query(api.integrations.listMine, {})).rejects.toThrow('Authentication required');
		await expect(t.query(api.integrations.isAdopted, {})).rejects.toThrow(
			'Authentication required'
		);
		await expect(
			t.mutation(api.integrations.adopt, { entries: [{ id: 'github', enabled: true }] })
		).rejects.toThrow('Authentication required');
		await expect(
			t.mutation(api.integrations.setEnabled, { id: 'github', enabled: true })
		).rejects.toThrow('Authentication required');
	});
});
