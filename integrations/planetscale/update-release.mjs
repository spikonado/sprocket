import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'PlanetScale CLI',
	repo: 'planetscale/cli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `pscale_${version}_macOS_arm64.tar.gz`,
		'darwin-x64': `pscale_${version}_macOS_amd64.tar.gz`,
		'linux-arm64': `pscale_${version}_linux_arm64.tar.gz`,
		'linux-x64': `pscale_${version}_linux_amd64.tar.gz`,
		'win32-arm64': `pscale_${version}_windows_arm64.zip`,
		'win32-x64': `pscale_${version}_windows_amd64.zip`
	}),
	checksumAssetsForVersion: (version) => [`pscale_${version}_checksums.txt`]
});
