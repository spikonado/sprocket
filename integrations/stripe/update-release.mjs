import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Stripe CLI',
	repo: 'stripe/stripe-cli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `stripe_${version}_mac-os_arm64.tar.gz`,
		'darwin-x64': `stripe_${version}_mac-os_x86_64.tar.gz`,
		'linux-arm64': `stripe_${version}_linux_arm64.tar.gz`,
		'linux-x64': `stripe_${version}_linux_x86_64.tar.gz`,
		'win32-arm64': `stripe_${version}_windows_x86_64.zip`,
		'win32-x64': `stripe_${version}_windows_x86_64.zip`
	}),
	checksumAssetsForVersion: () => [
		'stripe-linux-checksums.txt',
		'stripe-mac-checksums.txt',
		'stripe-windows-checksums.txt'
	]
});
