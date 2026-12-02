import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Supabase CLI',
	repo: 'supabase/cli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `supabase_${version}_darwin_arm64.tar.gz`,
		'darwin-x64': `supabase_${version}_darwin_amd64.tar.gz`,
		'linux-arm64': `supabase_${version}_linux_arm64.tar.gz`,
		'linux-x64': `supabase_${version}_linux_amd64.tar.gz`,
		'win32-arm64': `supabase_${version}_windows_arm64.zip`,
		'win32-x64': `supabase_${version}_windows_amd64.zip`
	}),
	checksumAssetsForVersion: () => ['checksums.txt']
});
