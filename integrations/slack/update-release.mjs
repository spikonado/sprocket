import { pinGitHubRelease } from '../update-github-release.mjs';

await pinGitHubRelease({
	name: 'Slack CLI',
	repo: 'slackapi/slack-cli',
	releasesPath: new URL('./releases.json', import.meta.url),
	packagesForVersion: (version) => ({
		'darwin-arm64': `slack_cli_${version}_macOS_arm64.tar.gz`,
		'darwin-x64': `slack_cli_${version}_macOS_amd64.tar.gz`,
		'linux-arm64': `slack_cli_${version}_linux_arm64.tar.gz`,
		'linux-x64': `slack_cli_${version}_linux_amd64.tar.gz`,
		// Slack ships no arm64 Windows build, and Windows on Arm runs the x64 one.
		'win32-arm64': `slack_cli_${version}_windows_64-bit.zip`,
		'win32-x64': `slack_cli_${version}_windows_64-bit.zip`
	})
});
