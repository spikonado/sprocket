import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { createQueuedRun, initConvexTest, seedOwnedThread } from './test.setup';

async function seedActiveRun(subject = 'user_alice', t = initConvexTest()) {
	const { asUser, threadId, repositoryKey } = await seedOwnedThread(t, subject);
	const executionSecret = crypto.randomUUID();
	const claimId = crypto.randomUUID();

	const { runId } = await createQueuedRun(
		t,
		asUser,
		threadId,
		crypto.randomUUID(),
		executionSecret,
		'Create an artifact'
	);

	const auth = { runId, claimId, executionSecret };
	await asUser.mutation(api.agentRuntime.start, auth);

	return { t, asUser, threadId, repositoryKey, auth };
}

describe('cloud artifacts', () => {
	it('pages more than 16 MB of content', async () => {
		const { t, asUser, repositoryKey } = await seedActiveRun();

		for (let i = 0; i < 36; i++) {
			await t.run(async (ctx) => {
				const artifactId = await ctx.db.insert('artifacts', {
					userId: 'user_alice',
					repositoryKey,
					registrationId: `registration-${i}`,
					title: `Notes ${i}`,
					revision: 1,
					updatedAt: 1
				});

				await ctx.db.insert('artifactContents', { artifactId, content: 'x'.repeat(500_000) });
			});
		}

		let cursor: string | null = null;
		let count = 0;
		let pages = 0;

		for (;;) {
			const result: { page: { content: string }[]; isDone: boolean; continueCursor: string } =
				await asUser.query(api.artifacts.listArtifacts, { repositoryKey, cursor });

			count += result.page.length;
			pages++;

			if (result.isDone) break;
			expect(result.continueCursor).not.toBe(cursor);
			cursor = result.continueCursor;
		}

		expect(count).toBe(36);
		expect(pages).toBeGreaterThan(4);

		const metadata = await asUser.query(api.artifacts.listArtifactMetadata, {
			repositoryKey,
			paginationOpts: { numItems: 50, cursor: null }
		});

		expect(metadata.isDone).toBe(true);
		expect(new Set(metadata.page.map(({ title }) => title)).size).toBe(36);
	});
});
