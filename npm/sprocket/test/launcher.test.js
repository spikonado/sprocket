import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ensureExecutable, run } from '../lib/launcher.js';

test('restores execute bits on unix binaries', { skip: process.platform === 'win32' }, () => {
	const directory = mkdtempSync(path.join(tmpdir(), 'sprocket-chmod-'));
	const binary = path.join(directory, 'sprocket');

	try {
		writeFileSync(binary, '#!/bin/sh\n');
		chmodSync(binary, 0o644);
		ensureExecutable(binary);
		assert.equal(statSync(binary).mode & 0o111, 0o111);

		chmodSync(binary, 0o555);
		ensureExecutable(binary);
		assert.equal(statSync(binary).mode & 0o111, 0o111);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('returns the native child exit code and removes signal handlers', async () => {
	const listeners = ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));
	assert.equal(await run(process.execPath, ['-e', 'process.exit(7)']), 7);
	assert.deepEqual(
		['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal)),
		listeners
	);
});

test('reports a failed native launch and removes signal handlers', async () => {
	const listeners = ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));
	await assert.rejects(run(path.join(tmpdir(), 'sprocket-missing', 'binary'), []), {
		code: 'ENOENT'
	});
	assert.deepEqual(
		['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal)),
		listeners
	);
});
