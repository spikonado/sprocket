import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import { assetNamed, fetchOk, verifyMetadata } from '../update-github-release.mjs';

const releasesPath = new URL('./releases.json', import.meta.url);
const check = process.argv[2] === '--check';
const pinned = check ? JSON.parse(await readFile(releasesPath, 'utf8')) : undefined;
const requestedVersion = pinned?.version ?? process.argv[2];
const releasesUrl = 'https://api.github.com/repos/Azure/azure-cli/releases';

const release = await (
	await fetchOk(
		requestedVersion ? `${releasesUrl}/tags/azure-cli-${requestedVersion}` : `${releasesUrl}/latest`
	)
).json();

if (release.draft || release.prerelease || !/^azure-cli-\d+\.\d+\.\d+$/.test(release.tag_name)) {
	throw new Error(`Pin a stable Azure CLI release (got ${release.tag_name}).`);
}

const version = release.tag_name.slice('azure-cli-'.length);

const packages = {
	'darwin-arm64': `azure-cli-${version}-macos-arm64.tar.gz`,
	'darwin-x64': `azure-cli-${version}-macos-x86_64.tar.gz`,
	'linux-arm64': `azure-cli-${version}-linux-arm64.tar.gz`,
	'linux-x64': `azure-cli-${version}-linux-x86_64.tar.gz`,
	'win32-x64': `azure-cli-${version}-x64.zip`
};

const platforms = {};

for (const [platform, assetName] of Object.entries(packages)) {
	const asset = assetNamed(release, 'Azure CLI', assetName);
	const response = await fetchOk(asset.browser_download_url);
	const digest = createHash('sha256');
	let bytes = 0;

	for await (const chunk of response.body) {
		bytes += chunk.length;
		digest.update(chunk);
	}

	const sha256 = digest.digest('hex');

	verifyMetadata(asset, bytes, sha256);
	platforms[platform] = { url: asset.browser_download_url, bytes, sha256 };
	console.log(`Verified ${assetName}: ${bytes} bytes, ${sha256}`);
}

const result = { version, platforms };

if (check) {
	if (JSON.stringify(pinned) !== JSON.stringify(result)) {
		throw new Error('The Azure CLI pin differs from the verified release.');
	}

	console.log(`Verified Azure CLI ${version} on all pinned platforms.`);
} else {
	await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);
	console.log(`Pinned Azure CLI ${version}.`);
}
