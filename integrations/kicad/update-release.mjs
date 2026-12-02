import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	assetNamed,
	fetchOk,
	fetchStableRelease,
	hash,
	verifyMetadata
} from '../update-github-release.mjs';

const NAME = 'KiCad integration';
const REPOSITORY = 'spikonado/sprocket-kicad-integration';
const toolDir = dirname(fileURLToPath(import.meta.url));
const releasesPath = join(toolDir, 'releases.json');
const requirementsPath = join(toolDir, 'requirements.txt');

const check = process.argv[2] === '--check';
const pinned = check ? JSON.parse(await readFile(releasesPath, 'utf8')) : undefined;
const requestedVersion = pinned?.version ?? process.argv[2];
const release = await fetchStableRelease(NAME, REPOSITORY, requestedVersion);
const version = release.tag_name.slice(1);
const manifest = JSON.parse((await downloadVerifiedText('manifest.json')).trim());
const requirements = await downloadVerifiedText('requirements.txt');

if (manifest.version !== version) {
	throw new Error(`Manifest version ${manifest.version} does not match ${release.tag_name}.`);
}

const platforms = Object.fromEntries(
	Object.entries(manifest.platforms).map(([platform, name]) => [platform, pinAsset(name)])
);

const routingTools = {
	version: manifest.routingTools.version,
	platforms: Object.fromEntries(
		Object.entries(manifest.routingTools.platforms).map(([platform, name]) => [
			platform,
			pinAsset(name)
		])
	)
};

const result = {
	version,
	kicad: manifest.kicad,
	platforms,
	kipy: { commit: manifest.kipy.commit, ...pinAsset(manifest.kipy.asset) },
	routingTools
};

if (check) {
	const pinnedRequirements = await readFile(requirementsPath, 'utf8');

	if (JSON.stringify(pinned) !== JSON.stringify(result) || pinnedRequirements !== requirements) {
		throw new Error('The KiCad integration pin differs from the published release.');
	}

	console.log(`Verified KiCad integration v${version}.`);
} else {
	await writeFile(requirementsPath, requirements);
	await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);

	// Released clients read pins from the old directory. See BACKWARDS_COMPATIBILITY.md.
	for (const file of ['releases.json', 'requirements.txt', 'kipy-api.py', 'kicad-view.py']) {
		await copyFile(join(toolDir, file), join(toolDir, '..', '..', 'tools', 'kicad', file));
	}

	console.log(`Pinned KiCad integration v${version}.`);
}

function pinAsset(name) {
	const asset = assetNamed(release, NAME, name);

	if (!asset.digest?.startsWith('sha256:')) {
		throw new Error(`${release.tag_name} asset ${name} has no sha256 digest.`);
	}

	return {
		url: asset.browser_download_url,
		bytes: asset.size,
		sha256: asset.digest.slice('sha256:'.length)
	};
}

async function downloadVerifiedText(name) {
	const asset = assetNamed(release, NAME, name);
	const bytes = Buffer.from(await (await fetchOk(asset.browser_download_url)).arrayBuffer());
	verifyMetadata(asset, bytes.length, hash(bytes));

	return bytes.toString('utf8');
}
