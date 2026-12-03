import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { assetNamed, fetchOk, hash, verifyMetadata } from '../update-github-release.mjs';

const releasesPath = new URL('./releases.json', import.meta.url);
const repository = 'https://api.github.com/repos/godotengine/godot/releases';
const stableGodot4Tag = /^4\.\d+(?:\.\d+)?-stable$/;
const check = process.argv[2] === '--check';
const pinned = check ? JSON.parse(await readFile(releasesPath, 'utf8')) : undefined;
const requestedVersion = pinned?.version ?? process.argv[2];
const release = await fetchGodot4Release(requestedVersion);
const version = release.tag_name.replace(/-stable$/, '');

const packages = {
	'darwin-arm64': `Godot_v${version}-stable_macos.universal.zip`,
	'darwin-x64': `Godot_v${version}-stable_macos.universal.zip`,
	'linux-arm64': `Godot_v${version}-stable_linux.arm64.zip`,
	'linux-x64': `Godot_v${version}-stable_linux.x86_64.zip`,
	'win32-arm64': `Godot_v${version}-stable_windows_arm64.exe.zip`,
	'win32-x64': `Godot_v${version}-stable_win64.exe.zip`
};

const manifestAsset = assetNamed(release, 'Godot', 'SHA512-SUMS.txt');

const manifestBytes = Buffer.from(
	await (await fetchOk(manifestAsset.browser_download_url)).arrayBuffer()
);

verifyMetadata(manifestAsset, manifestBytes.length, hash(manifestBytes));

const sha512Checksums = new Map();

for (const line of manifestBytes.toString('utf8').trim().split('\n')) {
	const trimmed = line.trim();

	if (!trimmed) continue;

	const match = /^([a-f0-9]{128})\s+\*?(.+)$/.exec(trimmed);

	if (!match) throw new Error(`Invalid checksum line in SHA512-SUMS.txt: ${line}`);

	sha512Checksums.set(match[2], match[1]);
}

const platforms = {};
const verified = new Map();

for (const [platform, assetName] of Object.entries(packages)) {
	let asset = verified.get(assetName);

	if (!asset) {
		const metadata = assetNamed(release, 'Godot', assetName);
		const response = await fetchOk(metadata.browser_download_url);
		const sha256Digest = createHash('sha256');
		const sha512Digest = createHash('sha512');
		let bytes = 0;

		for await (const chunk of response.body) {
			bytes += chunk.length;
			sha256Digest.update(chunk);
			sha512Digest.update(chunk);
		}

		const sha256 = sha256Digest.digest('hex');
		const sha512 = sha512Digest.digest('hex');
		verifyMetadata(metadata, bytes, sha256);

		if (sha512Checksums.get(assetName) !== sha512) {
			throw new Error(`${assetName} does not match SHA512-SUMS.txt.`);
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
		throw new Error('The Godot pin differs from the verified release.');
	}

	console.log(`Verified Godot ${version} on all pinned platforms.`);
} else {
	await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);
	console.log(`Pinned Godot ${version}.`);
}

async function fetchGodot4Release(version) {
	if (version) {
		const release = await (await fetchOk(`${repository}/tags/${version}-stable`)).json();

		if (release.draft || release.prerelease || !stableGodot4Tag.test(release.tag_name)) {
			throw new Error(`Pin a stable Godot 4 release (got ${release.tag_name}).`);
		}

		return release;
	}

	const releases = await (await fetchOk(`${repository}?per_page=30`)).json();

	const candidates = releases
		.filter(
			(candidate) =>
				!candidate.draft && !candidate.prerelease && stableGodot4Tag.test(candidate.tag_name)
		)
		.sort((left, right) => compareVersions(right.tag_name, left.tag_name));

	if (candidates.length === 0) {
		throw new Error('No stable Godot 4 release found.');
	}

	return candidates[0];
}

function compareVersions(leftTag, rightTag) {
	const parse = (tag) =>
		tag
			.replace(/-stable$/, '')
			.split('.')
			.map(Number);

	const left = parse(leftTag);
	const right = parse(rightTag);

	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		const delta = (left[index] ?? 0) - (right[index] ?? 0);

		if (delta !== 0) return delta;
	}

	return 0;
}
