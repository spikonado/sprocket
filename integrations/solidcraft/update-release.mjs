import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const releasesPath = new URL('./releases.json', import.meta.url);
const repository = 'https://api.github.com/repos/tangency-labs/solidcraft/releases';
const check = process.argv[2] === '--check';
const pinned = check ? JSON.parse(await readFile(releasesPath, 'utf8')) : undefined;
const requestedVersion = pinned?.version ?? process.argv[2];

const release = await (
	await fetchOk(
		requestedVersion ? `${repository}/tags/v${requestedVersion}` : `${repository}/latest`
	)
).json();

if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) {
	throw new Error('Pin a stable SolidCraft release.');
}

const version = release.tag_name.slice(1);

const packages = {
	'darwin-arm64': `solidcraft-${version}-macos-universal.dmg`,
	'darwin-x64': `solidcraft-${version}-macos-universal.dmg`,
	'linux-arm64': `solidcraft-${version}-linux-aarch64.tar.gz`,
	'linux-x64': `solidcraft-${version}-linux-x86_64.tar.gz`,
	'win32-arm64': `solidcraft-${version}-windows-arm64-portable.zip`,
	'win32-x64': `solidcraft-${version}-windows-x64-portable.zip`
};

const manifestAsset = assetNamed('SHA256SUMS.txt');

const manifestBytes = Buffer.from(
	await (await fetchOk(manifestAsset.browser_download_url)).arrayBuffer()
);

verifyMetadata(manifestAsset, manifestBytes.length, hash(manifestBytes));

const checksums = new Map(
	manifestBytes
		.toString('utf8')
		.trim()
		.split('\n')
		.map((line) => {
			const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim());

			if (!match) throw new Error(`Invalid checksum line: ${line}`);

			return [match[2], match[1]];
		})
);

const platforms = {};
const verified = new Map();

for (const [platform, name] of Object.entries(packages)) {
	let asset = verified.get(name);

	if (!asset) {
		const metadata = assetNamed(name);
		const response = await fetchOk(metadata.browser_download_url);
		const digest = createHash('sha256');
		let bytes = 0;

		for await (const chunk of response.body) {
			bytes += chunk.length;
			digest.update(chunk);
		}

		const sha256 = digest.digest('hex');
		verifyMetadata(metadata, bytes, sha256);

		if (checksums.get(name) !== sha256) {
			throw new Error(`${name} does not match SHA256SUMS.txt.`);
		}

		asset = { url: metadata.browser_download_url, bytes, sha256 };
		verified.set(name, asset);
		console.log(`Verified ${name}: ${bytes} bytes, ${sha256}`);
	}

	platforms[platform] = asset;
}

const result = { version, platforms };

if (check) {
	if (JSON.stringify(pinned) !== JSON.stringify(result)) {
		throw new Error('The SolidCraft pin differs from the verified release.');
	}

	console.log(`Verified SolidCraft ${version} on all pinned platforms.`);
} else {
	await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);
	console.log(`Pinned SolidCraft ${version}. Test the app and CLI before shipping this pin.`);
}

async function fetchOk(url) {
	const response = await fetch(url, { headers: { 'User-Agent': 'sprocket-solidcraft-release' } });

	if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);

	return response;
}

function assetNamed(name) {
	const asset = release.assets.find((candidate) => candidate.name === name);

	if (!asset) throw new Error(`SolidCraft ${release.tag_name} has no ${name}.`);

	return asset;
}

function verifyMetadata(asset, bytes, sha256) {
	if (asset.size !== bytes || asset.digest !== `sha256:${sha256}`) {
		throw new Error(`${asset.name} does not match GitHub's release metadata.`);
	}
}

function hash(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}
