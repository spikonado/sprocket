import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

if (process.argv.length !== 3) {
	throw new Error('Usage: bun integrations/blender/update-release.mjs <version|--check>');
}

const releasesPath = new URL('./releases.json', import.meta.url);
const argument = process.argv[2];
const check = argument === '--check';
const pinned = JSON.parse(await readFile(releasesPath, 'utf8'));
const version = check ? pinned.version : argument;
const versionMatch = /^(\d+\.\d+)\.\d+$/.exec(version);

if (!versionMatch) {
	throw new Error('Pin an explicit stable Blender version, such as 5.2.5.');
}

const [, series] = versionMatch;
const baseUrl = `https://download.blender.org/release/Blender${series}/`;

const packages = {
	'darwin-arm64': `blender-${version}-macos-arm64.dmg`,
	'linux-x64': `blender-${version}-linux-x64.tar.xz`,
	'win32-arm64': `blender-${version}-windows-arm64.zip`,
	'win32-x64': `blender-${version}-windows-x64.zip`
};

const checksumText = await (await fetchOk(`${baseUrl}blender-${version}.sha256`)).text();

const checksums = new Map(
	checksumText
		.trim()
		.split('\n')
		.map((line) => {
			const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim());

			if (!match) throw new Error(`Invalid checksum line: ${line}`);

			return [match[2], match[1]];
		})
);

const platforms = {};

for (const [platform, name] of Object.entries(packages)) {
	const sha256 = checksums.get(name);

	if (!sha256) throw new Error(`Blender ${version} has no checksum for ${name}.`);

	const url = `${baseUrl}${name}`;
	const response = await fetchOk(url, 'HEAD');
	const bytes = Number(response.headers.get('content-length'));

	if (!Number.isSafeInteger(bytes) || bytes <= 0) {
		throw new Error(`Missing or invalid Content-Length for ${name}.`);
	}

	platforms[platform] = { url, bytes, sha256 };
	console.log(`Checked metadata for ${name}: ${bytes} bytes, ${sha256}`);
}

const addon = pinned.addon;
const addonBytes = Buffer.from(await (await fetchOk(addon.url)).arrayBuffer());

if (
	addonBytes.length !== addon.bytes ||
	createHash('sha256').update(addonBytes).digest('hex') !== addon.sha256
) {
	throw new Error('The Blender MCP extension differs from its pinned checksum.');
}

const result = { version, platforms, addon };

if (check) {
	if (JSON.stringify(pinned) !== JSON.stringify(result)) {
		throw new Error('The Blender pin differs from the official release metadata.');
	}

	console.log(`Verified Blender ${version} metadata on all pinned platforms.`);
} else {
	await writeFile(releasesPath, `${JSON.stringify(result, null, '\t')}\n`);
	console.log(`Pinned Blender ${version}. Test the native app before shipping this pin.`);
}

async function fetchOk(url, method = 'GET') {
	const response = await fetch(url, {
		method,
		headers: { 'User-Agent': 'sprocket-blender-release' }
	});

	if (!response.ok) throw new Error(`Request failed for ${url}: ${response.status}`);

	return response;
}
