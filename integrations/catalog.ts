import airtable from './airtable/integration.json' with { type: 'json' };
import amplitude from './amplitude/integration.json' with { type: 'json' };
import atlassian from './atlassian/integration.json' with { type: 'json' };
import canva from './canva/integration.json' with { type: 'json' };
import circleci from './circleci/integration.json' with { type: 'json' };
import clerk from './clerk/integration.json' with { type: 'json' };
import cloudflare from './cloudflare/integration.json' with { type: 'json' };
import composio from './composio/integration.json' with { type: 'json' };
import contextDev from './context-dev/integration.json' with { type: 'json' };
import digitalocean from './digitalocean/integration.json' with { type: 'json' };
import elevenlabs from './elevenlabs/integration.json' with { type: 'json' };
import exa from './exa/integration.json' with { type: 'json' };
import executor from './executor/integration.json' with { type: 'json' };
import figma from './figma/integration.json' with { type: 'json' };
import firecrawl from './firecrawl/integration.json' with { type: 'json' };
import fireflies from './fireflies/integration.json' with { type: 'json' };
import fly from './fly/integration.json' with { type: 'json' };
import github from './github/integration.json' with { type: 'json' };
import gitlab from './gitlab/integration.json' with { type: 'json' };
import huggingface from './huggingface/integration.json' with { type: 'json' };
import kicad from './kicad/integration.json' with { type: 'json' };
import linear from './linear/integration.json' with { type: 'json' };
import make from './make/integration.json' with { type: 'json' };
import microsoftLearn from './microsoft-learn/integration.json' with { type: 'json' };
import mintlify from './mintlify/integration.json' with { type: 'json' };
import monday from './monday/integration.json' with { type: 'json' };
import monid from './monid/integration.json' with { type: 'json' };
import neon from './neon/integration.json' with { type: 'json' };
import newrelic from './newrelic/integration.json' with { type: 'json' };
import notion from './notion/integration.json' with { type: 'json' };
import paypal from './paypal/integration.json' with { type: 'json' };
import posthog from './posthog/integration.json' with { type: 'json' };
import postman from './postman/integration.json' with { type: 'json' };
import railway from './railway/integration.json' with { type: 'json' };
import resend from './resend/integration.json' with { type: 'json' };
import sanity from './sanity/integration.json' with { type: 'json' };
import sentry from './sentry/integration.json' with { type: 'json' };
import statsig from './statsig/integration.json' with { type: 'json' };
import stripe from './stripe/integration.json' with { type: 'json' };
import supabase from './supabase/integration.json' with { type: 'json' };
import todoist from './todoist/integration.json' with { type: 'json' };
import treg from './treg/integration.json' with { type: 'json' };
import vercel from './vercel/integration.json' with { type: 'json' };
import webflow from './webflow/integration.json' with { type: 'json' };
import zapier from './zapier/integration.json' with { type: 'json' };

export type IntegrationComponent =
	| { type: 'cli'; command: string }
	| { type: 'skill'; name: string }
	| { type: 'mcp'; id: string; url: string };

/** `id` is bare in the manifest; everywhere else built-in IDs carry `BUILT_IN_PREFIX`. */
export type IntegrationPackage = {
	id: string;
	name: string;
	description: string;
	iconUrl?: string;
	components: IntegrationComponent[];
	installer?: string;
};

// oxlint-disable-next-line typescript/consistent-type-assertions -- JSON imports widen component type tags to string.
export const integrationCatalog = [
	airtable,
	amplitude,
	atlassian,
	canva,
	circleci,
	clerk,
	cloudflare,
	composio,
	contextDev,
	digitalocean,
	elevenlabs,
	exa,
	executor,
	figma,
	firecrawl,
	fireflies,
	fly,
	github,
	gitlab,
	huggingface,
	kicad,
	linear,
	make,
	microsoftLearn,
	mintlify,
	monday,
	monid,
	neon,
	newrelic,
	notion,
	paypal,
	posthog,
	postman,
	railway,
	resend,
	sanity,
	sentry,
	statsig,
	stripe,
	supabase,
	todoist,
	treg,
	vercel,
	webflow,
	zapier
] as readonly IntegrationPackage[];

export const BUILT_IN_PREFIX = 'built-in:';
export const CUSTOM_PREFIX = 'custom:';
export const LOCAL_PREFIX = 'local:';

export const MAX_INTEGRATION_ID_LENGTH = 40;

/** Checks the part of a custom or local integration ID after its prefix. */
export function validIntegrationId(id: string) {
	return id.length <= MAX_INTEGRATION_ID_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
}

export function integrationSlug(name: string) {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, MAX_INTEGRATION_ID_LENGTH)
		.replace(/^-+|-+$/g, '');
}

export function builtInId({ id }: Pick<IntegrationPackage, 'id'>) {
	return `${BUILT_IN_PREFIX}${id}`;
}

export function builtInIntegration(id: string | undefined) {
	return integrationCatalog.find((integration) => builtInId(integration) === id);
}

/** Built-in rows have no `name` of their own. */
export function mcpServerName({ integrationId, name }: { integrationId: string; name?: string }) {
	return name ?? builtInIntegration(integrationId)?.name ?? integrationId;
}

/** `integrationId` and `serverId` are prefixed. */
export type RemoteMcpIntegration = IntegrationPackage & {
	integrationId: string;
	serverId: string;
	url: string;
};

export function integrationEnabled(
	preferences: { id: string; enabled: boolean }[] | undefined,
	id: string
) {
	return preferences?.find((preference) => preference.id === id)?.enabled ?? true;
}

export function installsSoftware({ installer }: Pick<IntegrationPackage, 'installer'>) {
	return installer === kicad.installer || installer === vercel.installer;
}

export const remoteMcpCatalog: RemoteMcpIntegration[] = integrationCatalog.flatMap((integration) =>
	integration.components.flatMap((component) =>
		component.type === 'mcp'
			? [
					{
						...integration,
						integrationId: builtInId(integration),
						serverId: builtInId(component),
						url: component.url
					}
				]
			: []
	)
);

export function remoteMcpIntegration(id: string | undefined) {
	return remoteMcpCatalog.find((integration) => integration.integrationId === id);
}
