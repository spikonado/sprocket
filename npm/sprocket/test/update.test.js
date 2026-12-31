import assert from 'node:assert/strict';
import test from 'node:test';

import { PACKAGE_NAME, checkForUpdate, createHost } from '../lib/update.js';

const NPM_CLI = '/usr/bin/node_modules/npm/bin/npm-cli.js';

const NPM_ROOT = '/usr/local/lib/node_modules';

const NPM_PACKAGE = `${NPM_ROOT}/usesprocket`;

function jsonResponse(body, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		async json() {
			return body;
		}
	};
}

function versionDoc(version) {
	return { name: PACKAGE_NAME, version };
}

function managerOf(command, args) {
	if (args.some((arg) => /npm-cli\.js$/i.test(arg)) || /(?:^|[/\\])npm(?:\.cmd)?$/i.test(command)) {
		return 'npm';
	}

	if (
		args.some((arg) => /pnpm\.cjs$/i.test(arg)) ||
		/(?:^|[/\\])pnpm(?:\.cmd|\.exe)?$/i.test(command)
	) {
		return 'pnpm';
	}

	if (
		args.some((arg) => /yarn\.js$/i.test(arg)) ||
		/(?:^|[/\\])yarn(?:\.cmd|\.exe)?$/i.test(command)
	) {
		return 'yarn';
	}

	if (/(?:^|[/\\])bun(?:\.exe)?$/i.test(command) || args.includes('pm')) {
		return 'bun';
	}

	return 'unknown';
}

function isInstallArgs(args) {
	return (
		(args.includes('install') && args.includes('--global')) ||
		(args.includes('add') && args.includes('--global')) ||
		(args.includes('global') && args.includes('add'))
	);
}

function testHost(options = {}) {
	const commands = [];
	const fetched = [];
	const lockFiles = options.lockFiles ?? new Map();
	let releaseInstall;

	const installHold = options.holdInstall
		? new Promise((resolve) => {
				releaseInstall = resolve;
			})
		: null;

	const host = createHost({
		platform: options.platform ?? 'linux',
		execPath: options.execPath ?? '/usr/bin/node',
		packageRoot: options.packageRoot ?? NPM_PACKAGE,
		currentVersion: options.currentVersion ?? '0.3.4',
		nativeVersion: () => options.nativeVersion ?? options.currentVersion ?? '0.3.4',
		pid: options.pid ?? 1001,
		env: options.env ?? { PATH: '/usr/bin' },
		tmpdir: options.tmpdir ?? (() => '/tmp'),
		homedir: options.homedir ?? (() => '/home/user'),
		isFile: options.isFile ?? ((file) => file === NPM_CLI || Boolean(options.files?.[file])),
		findExecutable: options.findExecutable ?? ((name) => options.executables?.[name]),
		realpath: options.realpath ?? ((file) => file),
		fetch:
			options.fetch ??
			(async (url) => {
				fetched.push(String(url));

				return jsonResponse(options.manifest ?? versionDoc('0.3.5'));
			}),
		runCommand: async (command, args, spawnOptions) => {
			commands.push({ command, args, options: spawnOptions });

			if (options.runCommand) {
				return options.runCommand(command, args, spawnOptions);
			}

			if (args.includes('pm') && args.includes('bin')) {
				return options.bunBin
					? { status: 0, stdout: options.bunBin, stderr: '' }
					: { status: 1, stdout: '', stderr: 'not bun' };
			}

			if (args.includes('global') && args.includes('dir') && !args.includes('add')) {
				return options.yarnDir
					? { status: 0, stdout: options.yarnDir, stderr: '' }
					: { status: 1, stdout: '', stderr: 'not yarn' };
			}

			if (args.includes('root') && args.includes('-g')) {
				const manager = managerOf(command, args);
				const stdout = manager === 'pnpm' ? options.pnpmRoot : (options.npmRoot ?? NPM_ROOT);

				return stdout
					? { status: 0, stdout, stderr: '' }
					: { status: 1, stdout: '', stderr: 'no root' };
			}

			if (isInstallArgs(args)) {
				if (installHold) {
					await installHold;
				}

				return options.install ?? { status: 0, stdout: '', stderr: '' };
			}

			if (args.at(-1) === '--version') {
				return options.launcherCheck ?? { status: 0, stdout: '0.3.5', stderr: '' };
			}

			return { status: 1, stdout: '', stderr: 'unexpected command' };
		},
		open:
			options.open ??
			(async (file, flags) => {
				if (flags === 'wx' && lockFiles.has(file)) {
					const error = new Error('EEXIST');
					error.code = 'EEXIST';
					throw error;
				}

				lockFiles.set(file, '');

				return {
					writeFile: async (contents) => {
						lockFiles.set(file, String(contents));
					},
					close: async () => {}
				};
			}),
		unlink:
			options.unlink ??
			(async (file) => {
				lockFiles.delete(file);
			}),
		readFile:
			options.readFile ??
			((file) => {
				if (lockFiles.has(file)) {
					return lockFiles.get(file);
				}

				const error = new Error('ENOENT');
				error.code = 'ENOENT';
				throw error;
			}),
		writeStdout: options.writeStdout ?? (() => {}),
		writeStderr: options.writeStderr ?? (() => {})
	});

	return { host, commands, fetched, lockFiles, releaseInstall };
}

test('offers a reinstall when the native package version differs from the launcher', async () => {
	for (const registryVersion of ['0.3.4', '0.3.3']) {
		const payload = await checkForUpdate(
			testHost({
				manifest: versionDoc(registryVersion),
				nativeVersion: '0.3.2'
			}).host
		);

		assert.equal(payload.status, 'available');
		assert.equal(payload.version, '0.3.4');
	}
});
