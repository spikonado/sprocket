import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import { fetchOk } from '../update-github-release.mjs';

const base = 'https://dl.google.com/dl/cloudsdk/channels/rapid';
const manifest = await fetchOk(`${base}/components-2.json`);

const { version } = await manifest.json();

const packages = {
	'darwin-arm64': 'darwin-arm.tar.gz',
	'darwin-x64': 'darwin-x86_64.tar.gz',
	'linux-arm64': 'linux-arm.tar.gz',
	'linux-x64': 'linux-x86_64.tar.gz',
	'win32-x64': 'windows-x86_64.zip'
};

const platforms = {};

for (const [platform, suffix] of Object.entries(packages)) {
	const url = `${base}/downloads/google-cloud-cli-${version}-${suffix}`;
	const response = await fetchOk(url);
	const hash = createHash('sha256');
	let bytes = 0;

	for await (const chunk of response.body) {
		hash.update(chunk);
		bytes += chunk.length;
	}

	platforms[platform] = { url, bytes, sha256: hash.digest('hex') };
}

await writeFile(
	new URL('./releases.json', import.meta.url),
	`${JSON.stringify({ version, platforms }, null, '\t')}\n`
);

console.log(`Pinned Google Cloud CLI ${version}`);
