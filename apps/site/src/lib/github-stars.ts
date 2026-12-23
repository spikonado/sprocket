import * as z from 'zod/mini';
import { SPROCKET_GITHUB_API_URL } from './sprocket-releases';

const gitHubRepoSchema = z.object({ stargazers_count: z.number() });

// One request per build or server instance. A failed fetch only hides the count.
export const sprocketStarCount: Promise<string | null> = fetch(SPROCKET_GITHUB_API_URL, {
	headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'usesprocket.dev' }
})
	.then(async (response) => {
		if (!response.ok) return null;

		const repo = gitHubRepoSchema.safeParse(await response.json());

		return repo.success
			? new Intl.NumberFormat('en', { notation: 'compact' }).format(repo.data.stargazers_count)
			: null;
	})
	.catch(() => null);
