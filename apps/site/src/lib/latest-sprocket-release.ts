import { GITHUB_TOKEN } from 'astro:env/server';
import * as z from 'zod/mini';
import {
	GITHUB_API_HEADERS,
	parseSprocketDesktopAssets,
	SPROCKET_GITHUB_API_URL,
	type SprocketRelease
} from './sprocket-releases';

const gitHubReleaseSchema = z.object({
	tag_name: z.string(),
	html_url: z.string(),
	draft: z.boolean(),
	prerelease: z.boolean(),
	assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() }))
});

// Throws so a failed fetch fails the build and keeps the last deployment, whose download links work.
// The newest release has no installers until Desktop Release uploads them, so it can be skipped.
export async function fetchLatestSprocketRelease(): Promise<SprocketRelease> {
	const response = await fetch(`${SPROCKET_GITHUB_API_URL}/releases?per_page=10`, {
		headers: GITHUB_TOKEN
			? { ...GITHUB_API_HEADERS, Authorization: `Bearer ${GITHUB_TOKEN}` }
			: GITHUB_API_HEADERS
	});

	if (!response.ok) {
		throw new Error(
			`Fetching Sprocket releases failed: ${response.status} ${await response.text()}`
		);
	}

	const releases = z.array(gitHubReleaseSchema).parse(await response.json());

	for (const release of releases) {
		// GitHub lists drafts when the token has write access.
		if (release.draft || release.prerelease) {
			continue;
		}

		const assets = parseSprocketDesktopAssets(release.assets);

		if (assets.length > 0) {
			return {
				version: release.tag_name.replace(/^v/, ''),
				tagName: release.tag_name,
				htmlUrl: release.html_url,
				assets
			};
		}
	}

	throw new Error(`None of the latest ${releases.length} Sprocket releases has desktop downloads.`);
}
