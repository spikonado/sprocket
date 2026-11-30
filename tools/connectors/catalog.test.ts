import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { integrationCatalog } from '../../integrations/catalog.ts';

const packages = new URL('../../integrations/', import.meta.url);

test('reviewed packages are all cataloged with sorted unique ids and HTTPS endpoints', async () => {
	const directories = (await readdir(packages, { withFileTypes: true }))
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();

	assert.deepEqual(
		integrationCatalog.map(({ id }) => id),
		directories
	);

	for (const entry of integrationCatalog) {
		const { id, iconUrl, components } = entry;

		assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);

		if (iconUrl) assert.equal(new URL(iconUrl).protocol, 'https:', `${id}: ${iconUrl}`);

		for (const component of components) {
			if (component.type === 'mcp') {
				assert.match(component.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
				assert.equal(new URL(component.url).protocol, 'https:', `${id}: ${component.url}`);
			}
		}
	}
});
