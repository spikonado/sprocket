import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

export async function pinGitHubRelease({
	name,
	repo,
	releasesPath,
	packagesForVersion,
	tagPrefix = 'v',
	checksumAssetsForVersion = () => []
}) {
	const check = process.argv[2] === '--check';
	const pinned = check ? JSON.parse(await readFile(releasesPath, 'utf8')) : undefined;
	const requestedVersion = pinned?.version ?? process.argv[2];
	const release = await fetchStableRelease(name, repo, requestedVersion, tagPrefix);
	const version = release.tag_name.slice(tagPrefix.length);
	const packages = packagesForVersion(version);
	const checksums = new Map();

	for (const checksumName of checksumAssetsForVersion(version)) {
		const manifestAsset = assetNamed(release, name, checksumName);

		const manifestBytes = Buffer.from(
			await (await fetchOk(manifestAsset.browser_download_url)).arrayBuffer()
		);

		verifyMetadata(manifestAsset, manifestBytes.length, hash(manifestBytes));

		for (const line of manifestBytes.toString('utf8').trim().split('\n')) {
			const trimmed = line.trim();

			if (!trimmed) continue;

			const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(trimmed);

			if (!match) throw new Error(`Invalid checksum line in ${checksumName}: ${line}`);

			checksums.set(match[2], match[1]);
		}
	}

	const platforms = {};
	const verified = new Map();

	for (const [platform, assetName] of Object.entries(packages)) {
		let asset = verified.get(assetName);

		if (!asset) {
			const metadata = assetNamed(release, name, assetName);
			const response = await fetchOk(metadata.browser_download_url);
			const digest = createHash('sha256');
			let bytes = 0;

			for await (const chunk of response.body) {
				bytes += chunk.length;
				digest.update(chunk);
			}

			const sha256 = digest.digest('hex');
			verifyMetadata(metadata, bytes, sha256);

			if (checksums.size > 0 && checksums.get(assetName) !== sha256) {
				throw new Error(`${assetName} does not match upstream checksums.`);
			}

			asset = { url: metadata.browser_download_url, bytes, sha256 };
			verified.set(assetName, asset);
			console.log(`Verified ${assetName}: ${bytes} bytes, ${sha256}`);
		}

		platforms[platform] = asset;
	}

	const result = { version, platforms };

	if (check) {
		if (JSON.stringify(pinned) !== JSON.stringify(result)) {
			throw new Error(`The ${name} pin differs from the verified release.`);
		}

		console.log(`Verified ${name} ${version} on all pinned platforms.`);
	} else {
		await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`Pinned ${name} ${version}.`);
	}
}

export async function fetchStableRelease(name, repo, requestedVersion, tagPrefix = 'v') {
	const repository = `https://api.github.com/repos/${repo}/releases`;

	const release = await (
		await fetchOk(
			requestedVersion
				? `${repository}/tags/${tagPrefix}${requestedVersion}`
				: `${repository}/latest`
		)
	).json();

	if (
		release.draft ||
		release.prerelease ||
		!release.tag_name.startsWith(tagPrefix) ||
		!/^\d+\.\d+\.\d+$/.test(release.tag_name.slice(tagPrefix.length))
	) {
		throw new Error(`Pin a stable ${name} release (got ${release.tag_name}).`);
	}

	return release;
}

export async function fetchOk(url) {
	const headers = { 'User-Agent': 'sprocket-integration-release' };
	const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;

	if (token && url.startsWith('https://api.github.com/')) {
		headers.Authorization = `Bearer ${token}`;
	}

	const response = await fetch(url, { headers });

	if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);

	return response;
}

export function assetNamed(release, integrationName, assetName) {
	const asset = release.assets.find((candidate) => candidate.name === assetName);

	if (!asset) throw new Error(`${integrationName} ${release.tag_name} has no ${assetName}.`);

	return asset;
}

export function verifyMetadata(asset, bytes, sha256) {
	if (asset.size !== bytes) {
		throw new Error(`${asset.name} size does not match GitHub's release metadata.`);
	}

	if (asset.digest && asset.digest !== `sha256:${sha256}`) {
		throw new Error(`${asset.name} digest does not match GitHub's release metadata.`);
	}
}

export function hash(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}
