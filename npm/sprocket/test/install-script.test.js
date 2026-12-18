import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const linux = { skip: process.platform !== 'linux' };

test('a failed update preserves the CLI and matching web app', linux, (t) => {
	const home = mkdtempSync(join(tmpdir(), 'sprocket install '));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` };

	const run = (cmd, ...args) =>
		execFileSync(cmd, args, { cwd: home, env, encoding: 'utf8', stdio: 'pipe' });

	const write = (file, text) => writeFileSync(join(home, file), text, { mode: 0o755 });
	const native = `sprocket-linux-${process.arch}-gnu`;
	write(
		'curl',
		`#!/bin/sh
while [ "$1" != -o ]; do shift; done
cp "$HOME/\${3##*/}" "$2"
`
	);
	mkdirSync(join(home, 'package/bin'), { recursive: true });
	mkdirSync(join(home, 'package/web'));

	function publish(version) {
		write(
			'package/bin/sprocket',
			`#!/bin/sh
echo "${version} $(cat "$(dirname "$0")/../share/sprocket/web/index.html")"
`
		);
		write('package/web/index.html', version);

		for (const [name, member, manifest] of [
			[`@spikonado/${native}`, 'package/bin/sprocket', version],
			['usesprocket', 'package/web', 'latest']
		]) {
			const archive = `${name.split('/').at(-1)}-${version}.tgz`;
			run('tar', '-czf', archive, member);

			const digest = createHash('sha512')
				.update(readFileSync(join(home, archive)))
				.digest('base64');

			const tarball = `https://registry.npmjs.org/${name}/-/${archive}`;
			const dist = { tarball, integrity: `sha512-${digest}` };
			write(manifest, JSON.stringify({ version, dist }));
		}
	}

	publish('1.9.0');
	const script = new URL('../../../apps/site/public/install.sh', import.meta.url);
	const instructions = execFileSync('sh', { input: readFileSync(script), env, encoding: 'utf8' });
	assert.match(instructions, /\.local\/bin/);
	env.PATH = `${home}/.local/bin:${env.PATH}`;
	publish('1.10.0');
	assert.match(run('sprocket', 'update', '--check'), /1\.10\.0/);
	write('usesprocket-1.10.0.tgz', 'truncated');
	assert.throws(() => run('sprocket', 'update'), /SHA-512/);
	assert.equal(run('sprocket').trim(), '1.9.0 1.9.0');
	publish('1.10.0');
	run('sprocket', 'update');
	assert.equal(run('sprocket').trim(), '1.10.0 1.10.0');
});
