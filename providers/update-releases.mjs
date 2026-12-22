// Pins each provider CLI to its stable channel, which its official installer installs, so the
// host can offer an update when the user's copy is older.
import { readFile, writeFile } from 'node:fs/promises';

const releasesPath = new URL('./releases.json', import.meta.url);

async function fetchOk(url) {
	const response = await fetch(url);

	if (!response.ok) throw new Error(`${url} returned ${response.status}`);

	return response;
}

const channels = {
	'claude-code': async () =>
		(
			await (await fetchOk('https://downloads.claude.ai/claude-code-releases/stable')).text()
		).trim(),
	// `1.5.1-R11278.1` prints as `Muse Code 1.5.1 (1.5.1-R11278.1)`, and the host compares `x.y.z`.
	muse: async () =>
		(await (await fetchOk('https://api.meta.ai/muse-code/channels/muse-stable')).json()).version
};

const releases = JSON.parse(await readFile(releasesPath, 'utf8'));
let failed = false;

// One upstream outage shouldn't hold back the other provider.
for (const [id, latest] of Object.entries(channels)) {
	try {
		const version = /^\d+\.\d+\.\d+/.exec(await latest())?.[0];

		if (!version) throw new Error('the channel has no x.y.z version');
		releases[id] = version;
	} catch (error) {
		console.error(`Couldn't pin ${id}: ${error.message}`);
		failed = true;
	}
}

await writeFile(releasesPath, `${JSON.stringify(releases, null, '\t')}\n`);

if (failed) process.exit(1);
