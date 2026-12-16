import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import convex from '../integrations/convex/integration.json' with { type: 'json' };

const SKILLS = {
	'agent-browser': {
		// What `agent-browser skills get core` prints.
		upstream: 'vercel-labs/agent-browser/v{version}/skill-data/core/SKILL.md',
		description:
			'Browser automation CLI. Use for website interaction, Electron app automation, and exploratory testing.'
	},
	'agent-desktop': {
		// What `agent-desktop skills get desktop` prints.
		upstream: 'vercel-labs/agent-desktop/v{version}/skills/agent-desktop/SKILL.md',
		description:
			'Operate desktop applications on macOS, Windows and Linux through native accessibility trees, using the agent-desktop CLI. Use when an AI agent must see or act on a desktop GUI.'
	},
	'frontend-design': {
		upstream: 'anthropics/skills/main/skills/frontend-design/SKILL.md',
		description:
			"Guidance for distinctive, intentional visual design when building new UI or reshaping an existing one. Helps with aesthetic direction, typography, and making choices that don't read as templated defaults."
	},
	'modern-web-guidance': {
		// What `agent-browser skills get modern-web-guidance` prints.
		upstream: 'vercel-labs/agent-browser/v{version}/skill-data/modern-web-guidance/SKILL.md',
		tool: 'agent-browser',
		description:
			"Use when building or modernizing web UI with current platform features and Baseline data from Chrome's Modern Web Guidance, or when checking that a change fixed layout shift, respects reduced motion or the color scheme, or gives a dialog correct focus and inertness in the built page."
	},
	'ui-sdk': {
		upstream: 'vercel-labs/ui/main/packages/core/skills/ui-sdk/SKILL.md',
		description:
			"Builds interfaces with ui-sdk in React, Vue, Svelte, Solid or web components. Covers choosing and composing its components, building a component or behavior it doesn't ship from @ui-sdk/core (like a stepper, splitter, transfer list or emoji picker), making the interface usable by agents through createAgent, agent tools and WebMCP, and testing keyboard, focus, ARIA, server rendering and right to left, including writing tests for an existing component. Use whenever a project has @ui-sdk/* installed or the user mentions ui-sdk."
	}
};

const INTEGRATION_SKILLS = [
	{
		integration: 'google-cloud',
		name: 'finding-google-skills',
		upstream: 'google/skills/main/skills/developers/finding-google-skills/SKILL.md'
	},
	...convex.components
		.filter((component) => component.type === 'skill')
		.map(({ name }) => ({
			integration: convex.id,
			name,
			upstream: `convex/agent-skills/main/skills/${name}/SKILL.md`
		})),
	{
		integration: 'cloudflare',
		name: 'cf-cli',
		upstream: 'cloudflare/skills/main/skills/cf-cli/SKILL.md'
	},
	{
		integration: 'github',
		name: 'gh',
		upstream: 'cli/cli/trunk/skills/gh/SKILL.md'
	},
	{
		integration: 'supabase',
		name: 'supabase',
		upstream: 'supabase/agent-skills/main/skills/supabase/SKILL.md'
	},
	{
		integration: 'supabase',
		name: 'supabase-postgres-best-practices',
		upstream: 'supabase/agent-skills/main/skills/supabase-postgres-best-practices/SKILL.md'
	},
	{
		integration: 'stripe',
		name: 'stripe-best-practices',
		upstream: 'stripe/ai/main/skills/stripe-best-practices/SKILL.md'
	},
	{
		integration: 'railway',
		name: 'use-railway',
		upstream: 'railwayapp/railway-skills/main/plugins/railway/skills/use-railway/SKILL.md'
	},
	{
		integration: 'huggingface',
		name: 'hf-cli',
		upstream: 'huggingface/skills/main/skills/hf-cli/SKILL.md'
	},
	{
		integration: 'sentry',
		name: 'sentry-debug-issue',
		upstream: 'getsentry/sentry-for-ai/main/src/skills/sentry-debug-issue/SKILL.md'
	},
	{
		integration: 'sentry',
		name: 'sentry-instrument',
		upstream: 'getsentry/sentry-for-ai/main/src/skills/sentry-instrument/SKILL.md'
	},
	{
		integration: 'sentry',
		name: 'sentry-create-alert',
		upstream: 'getsentry/sentry-for-ai/main/src/skills/sentry-create-alert/SKILL.md'
	},
	{
		integration: 'neon',
		name: 'neon',
		upstream: 'neondatabase/agent-skills/main/skills/neon/SKILL.md'
	},
	{
		integration: 'neon',
		name: 'neon-postgres',
		upstream: 'neondatabase/agent-skills/main/skills/neon-postgres/SKILL.md'
	},
	{
		integration: 'resend',
		name: 'resend',
		upstream: 'resend/resend-skills/main/skills/resend/SKILL.md'
	},
	{
		integration: 'resend',
		name: 'email-best-practices',
		upstream: 'resend/resend-skills/main/skills/email-best-practices/SKILL.md'
	},
	{
		integration: 'sanity',
		name: 'sanity-best-practices',
		upstream: 'sanity-io/agent-toolkit/main/skills/sanity-best-practices/SKILL.md'
	},
	{
		integration: 'circleci',
		name: 'circleci-builds',
		upstream: 'CircleCI-Public/skills/main/plugins/circleci/skills/builds/SKILL.md'
	},
	{
		integration: 'circleci',
		name: 'circleci-config',
		upstream: 'CircleCI-Public/skills/main/plugins/circleci/skills/config/SKILL.md'
	},
	{
		integration: 'dodo-payments',
		name: 'dodo-payments',
		upstream: 'dodopayments/skills/main/dodo-payments/dodo-payments/SKILL.md'
	},
	{
		integration: 'netlify',
		name: 'netlify-config',
		upstream: 'netlify/context-and-tools/main/skills/netlify-config/SKILL.md'
	},
	{
		integration: 'netlify',
		name: 'netlify-functions',
		upstream: 'netlify/context-and-tools/main/skills/netlify-functions/SKILL.md'
	},
	{
		integration: 'planetscale',
		name: 'planetscale-pscale-cli-automation',
		upstream: 'planetscale/skills/main/planetscale-pscale-cli-automation/SKILL.md'
	},
	{
		integration: 'planetscale',
		name: 'planetscale-mcp-agent-operating-model',
		upstream: 'planetscale/skills/main/planetscale-mcp-agent-operating-model/SKILL.md'
	},
	{
		integration: 'polar',
		name: 'polar-integration',
		upstream: 'polarsource/agent-toolkit/main/skills/polar-integration/SKILL.md'
	},
	{
		integration: 'workos',
		name: 'workos',
		upstream: 'workos/skills/main/plugins/workos/skills/workos/SKILL.md'
	},
	{
		integration: 'workos',
		name: 'workos-widgets',
		upstream: 'workos/skills/main/plugins/workos/skills/workos-widgets/SKILL.md'
	}
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const includeUnversioned = process.argv.includes('--include-unversioned');

async function syncSkill({ name, upstream, tool = name, description, destination }) {
	if (!upstream.includes('{version}') && !includeUnversioned) {
		return;
	}

	let source = upstream;

	if (upstream.includes('{version}')) {
		const { version } = JSON.parse(
			await readFile(join(root, 'tools', tool, 'releases.json'), 'utf8')
		);

		source = upstream.replace('{version}', version);
	}

	const url = `https://raw.githubusercontent.com/${source}`;
	const response = await fetch(url);

	if (!response.ok) {
		throw new Error(`Download failed for ${url}: ${response.status}`);
	}

	const baseUrl = url.replace(/\/SKILL\.md$/, '');
	const raw = await response.text();
	let content;

	if (description) {
		content =
			`---\nname: ${name}\ndescription: ${description}\n---\n` +
			raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
	} else {
		const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);

		if (!match) {
			throw new Error(`Missing frontmatter in ${url}`);
		}

		const frontmatter = /^name:.*$/m.test(match[1])
			? match[1].replace(/^name:.*$/m, `name: ${name}`)
			: `name: ${name}\n${match[1]}`;

		content = `---\n${frontmatter}\n---\n${raw.slice(match[0].length)}`;
	}

	// Built-in skills ship as one file, so links to sibling files must point at upstream.
	content = content
		.replaceAll('](references/', `](${baseUrl}/references/`)
		.replaceAll('](./references/', `](${baseUrl}/references/`);

	if (!description) {
		content = content
			.replaceAll(
				/(`([\w-]+)`(?: skill,| and its)\s*)`(?:\.\/)?references\/([\w./-]+)`/g,
				(_, prefix, sibling, path) =>
					`${prefix}\`${new URL(`../${sibling}/references/${path}`, `${baseUrl}/`).href}\``
			)
			.replaceAll(
				/`\.\.\/([\w.-]+\/(?:references\/[\w./-]+|SKILL\.md))`/g,
				(_, path) => `\`${new URL(`../${path}`, `${baseUrl}/`).href}\``
			)
			.replaceAll(/`(?:\.\/)?references\/([\w./-]+)`/g, `\`${baseUrl}/references/$1\``)
			.replaceAll(/^references\/([\w./-]+)$/gm, `${baseUrl}/references/$1`);
	}

	await mkdir(dirname(destination), { recursive: true });
	await writeFile(destination, content);
}

for (const [name, entry] of Object.entries(SKILLS)) {
	await syncSkill({
		name,
		...entry,
		destination: join(root, 'crates/sprocket-workspace/skills', name, 'SKILL.md')
	});
}

for (const entry of INTEGRATION_SKILLS) {
	await syncSkill({
		...entry,
		destination: join(root, 'integrations', entry.integration, 'skills', entry.name, 'SKILL.md')
	});
}
