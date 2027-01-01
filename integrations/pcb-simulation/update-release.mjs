import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'PCB Simulation',
	repo: 'spikonado/sprocket-pcb-simulation-integration',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) =>
		Object.fromEntries(
			['darwin-arm64', 'linux-arm64', 'linux-x64'].map((platform) => [
				platform,
				`pcb-simulation-${version}-${platform}.tar.gz`
			])
		)
});
