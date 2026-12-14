import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'wacli',
	repo: 'openclaw/wacli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `wacli_${version}_darwin_arm64.tar.gz`,
		'darwin-x64': `wacli_${version}_darwin_amd64.tar.gz`,
		'linux-arm64': `wacli_${version}_linux_arm64.tar.gz`,
		'linux-x64': `wacli_${version}_linux_amd64.tar.gz`,
		'win32-arm64': `wacli_${version}_windows_amd64.zip`,
		'win32-x64': `wacli_${version}_windows_amd64.zip`
	}),
	checksumAssetsForVersion: () => ['checksums.txt']
});
