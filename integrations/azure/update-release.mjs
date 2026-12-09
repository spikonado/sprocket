import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Azure CLI',
	repo: 'Azure/azure-cli',
	tagPrefix: 'azure-cli-',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `azure-cli-${version}-macos-arm64.tar.gz`,
		'darwin-x64': `azure-cli-${version}-macos-x86_64.tar.gz`,
		'linux-arm64': `azure-cli-${version}-linux-arm64.tar.gz`,
		'linux-x64': `azure-cli-${version}-linux-x86_64.tar.gz`,
		'win32-x64': `azure-cli-${version}-x64.zip`
	})
});
