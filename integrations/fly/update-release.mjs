import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Fly CLI',
	repo: 'superfly/flyctl',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `flyctl_${version}_macOS_arm64.tar.gz`,
		'darwin-x64': `flyctl_${version}_macOS_x86_64.tar.gz`,
		'linux-arm64': `flyctl_${version}_Linux_arm64.tar.gz`,
		'linux-x64': `flyctl_${version}_Linux_x86_64.tar.gz`,
		'win32-arm64': `flyctl_${version}_Windows_arm64.zip`,
		'win32-x64': `flyctl_${version}_Windows_x86_64.zip`
	}),
	checksumAssetsForVersion: (version) => [`flyctl_${version}_checksums.txt`]
});
