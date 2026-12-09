import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import {
	builtInIntegration,
	hasBundledLogo,
	integrationCatalog,
	matchesIntegration,
	parseIntegrationId,
	remoteMcpIntegration
} from '../../integrations/catalog.ts';

const packages = new URL('../../integrations/', import.meta.url);

test('integration search discovers capabilities kept in keywords alongside descriptions', () => {
	for (const [id, keywords] of [
		['atlassian', ['jira']],
		['aws', ['amazon', 'cloudwatch']],
		['azure', ['microsoft', 'bicep']],
		['fly', ['managed', 'postgres']],
		['godot', ['gamedev', 'gdscript']],
		['google-cloud', ['gcp', 'observability']],
		['kicad', ['drc']],
		['solidcraft', ['cad', 'geometry']],
		['composio', ['ai', 'agents', 'tool-calling']],
		['convex', ['backend', 'insights']],
		['elevenlabs', ['generate', 'speech']],
		['x', ['twitter', 'tweets']]
	] as const) {
		const matches = integrationCatalog.filter((entry) => matchesIntegration(entry, [...keywords]));
		assert.ok(
			matches.some((entry) => entry.id === id),
			`${id}: ${keywords.join(' ')}`
		);
	}

	const atlassian = integrationCatalog.find((entry) => entry.id === 'atlassian');
	assert.ok(atlassian);
	assert.equal(matchesIntegration(atlassian, ['jira', 'work']), true);
});

test('reviewed packages are all cataloged with sorted unique ids, one logo source, and HTTPS endpoints', async () => {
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

		assert.notEqual(
			Boolean(iconUrl),
			hasBundledLogo(id),
			`${id}: give integrations/${id}/integration.json an iconUrl, or add ${id} to bundledLogoIds in integrations/catalog.ts and ship its logo in integrationLogo (not both)`
		);

		if (iconUrl) assert.equal(new URL(iconUrl).protocol, 'https:', `${id}: ${iconUrl}`);

		for (const component of components) {
			if (component.type === 'mcp' && 'url' in component) {
				assert.equal(new URL(component.url).protocol, 'https:', `${id}: ${component.url}`);
			}
		}
	}
});

test('local MCP namespaces are distinct from custom remote IDs', () => {
	assert.deepEqual(parseIntegrationId('custom:local:files'), {
		scope: 'custom',
		local: true,
		id: 'files'
	});
	assert.deepEqual(parseIntegrationId('custom:local'), {
		scope: 'custom',
		local: false,
		id: 'local'
	});
	assert.equal(parseIntegrationId('custom:local:files:extra'), null);
	assert.equal(builtInIntegration('built-in:local:solidcraft')?.id, 'solidcraft');
	assert.equal(remoteMcpIntegration('built-in:local:solidcraft'), undefined);
});
