import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Railway CLI',
	repo: 'railwayapp/cli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `railway-v${version}-aarch64-apple-darwin.tar.gz`,
		'darwin-x64': `railway-v${version}-x86_64-apple-darwin.tar.gz`,
		'linux-arm64': `railway-v${version}-aarch64-unknown-linux-musl.tar.gz`,
		'linux-x64': `railway-v${version}-x86_64-unknown-linux-musl.tar.gz`,
		'win32-arm64': `railway-v${version}-aarch64-pc-windows-msvc.zip`,
		'win32-x64': `railway-v${version}-x86_64-pc-windows-msvc.zip`
	})
});
