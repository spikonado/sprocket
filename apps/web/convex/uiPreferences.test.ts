import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { initConvexTest } from './test.setup';

describe('theme preferences', () => {
	it.each([
		['automaticThreadTitles', api.uiPreferences.setAutomaticThreadTitles],
		['automaticAgentContinuation', api.uiPreferences.setAutomaticAgentContinuation],
		['restrictSubagentsToProvider', api.uiPreferences.setRestrictSubagentsToProvider],
		['restrictSubagentsToParentModel', api.uiPreferences.setRestrictSubagentsToParentModel],
		['coAuthorCommits', api.uiPreferences.setCoAuthorCommits],
		['autoPullCheckouts', api.uiPreferences.setAutoPullCheckouts]
	] as const)('syncs %s per account and preserves the theme', async (field, setPreference) => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		const otherSession = t.withIdentity({ subject: 'alice' });
		const bob = t.withIdentity({ subject: 'bob' });
		await alice.mutation(api.uiPreferences.setTheme, { theme: 'dark' });
		await alice.mutation(setPreference, { enabled: false });
		expect(await otherSession.query(api.uiPreferences.getMine, {})).toMatchObject({
			theme: 'dark',
			[field]: false
		});
		await otherSession.mutation(api.uiPreferences.setTheme, { theme: 'light' });
		expect(await alice.query(api.uiPreferences.getMine, {})).toMatchObject({
			theme: 'light',
			[field]: false
		});
		await bob.mutation(setPreference, { enabled: true });
		expect(await bob.query(api.uiPreferences.getMine, {})).toMatchObject({ [field]: true });
		expect(await alice.query(api.uiPreferences.getMine, {})).toMatchObject({ [field]: false });
		await expect(t.mutation(setPreference, { enabled: false })).rejects.toThrow(
			'Authentication required'
		);
	});

	it('syncs themes between sessions while isolating accounts', async () => {
		const t = initConvexTest();
		const alice = t.withIdentity({ subject: 'alice' });
		const otherAliceSession = t.withIdentity({ subject: 'alice' });
		const bob = t.withIdentity({ subject: 'bob' });
		expect(await alice.query(api.uiPreferences.getMine, {})).toEqual({
			shareConversationContent: false
		});

		const saved = await alice.mutation(api.uiPreferences.setTheme, { theme: 'dark' });
		expect(await otherAliceSession.query(api.uiPreferences.getMine, {})).toEqual({
			...saved,
			shareConversationContent: false
		});
		expect(await bob.query(api.uiPreferences.getMine, {})).toEqual({
			shareConversationContent: false
		});

		const updated = await otherAliceSession.mutation(api.uiPreferences.setTheme, {
			theme: 'light'
		});

		expect(updated?._id).toBe(saved?._id);
		expect(await alice.query(api.uiPreferences.getMine, {})).toMatchObject({ theme: 'light' });
		await expect(t.query(api.uiPreferences.getMine, {})).rejects.toThrow('Authentication required');
	});

	it('enables only Spikonado until the user enables more providers', async () => {
		const alice = initConvexTest().withIdentity({ subject: 'alice' });
		expect(await alice.query(api.uiPreferences.getMyEnabledProviders, {})).toEqual(['spikonado']);
		expect(
			await alice.query(api.uiPreferences.getMyEnabledProviders, {
				knownProviders: ['spikonado', 'claude', 'anthropic', 'vercel', 'openrouter']
			})
		).toEqual(['spikonado']);

		await alice.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'spikonado', enabled: false },
				{ provider: 'openai', enabled: true }
			]
		});

		expect(await alice.query(api.uiPreferences.getMyEnabledProviders, {})).toEqual([
			'chatgpt',
			'openai'
		]);

		await alice.mutation(api.uiPreferences.enableProvider, { provider: 'anthropic' });
		expect(
			await alice.query(api.uiPreferences.getMyEnabledProviders, {
				knownProviders: ['openai', 'chatgpt', 'spikonado', 'anthropic']
			})
		).toEqual(['chatgpt', 'openai', 'anthropic']);
	});

	it('removes providers and falls back to Spikonado when none stay enabled', async () => {
		const alice = initConvexTest().withIdentity({ subject: 'alice' });
		await alice.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'spikonado', enabled: false }
			]
		});

		await alice.mutation(api.uiPreferences.removeProvider, { provider: 'chatgpt' });
		expect(await alice.query(api.uiPreferences.getMyProviderOrder, {})).toEqual([
			{ provider: 'spikonado', enabled: true }
		]);
		await expect(
			alice.mutation(api.uiPreferences.removeProvider, { provider: 'spikonado' })
		).rejects.toThrow('Spikonado cannot be removed');
	});

	it('rejects a provider order that disables every provider', async () => {
		const alice = initConvexTest().withIdentity({ subject: 'alice' });

		await expect(
			alice.mutation(api.uiPreferences.setProviderOrder, {
				providerOrder: [
					{ provider: 'chatgpt', enabled: false },
					{ provider: 'spikonado', enabled: false },
					{ provider: 'openai', enabled: false }
				]
			})
		).rejects.toThrow('at least one enabled');
	});
});
