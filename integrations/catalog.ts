import airtable from './airtable/integration.json' with { type: 'json' };
import amplitude from './amplitude/integration.json' with { type: 'json' };
import atlassian from './atlassian/integration.json' with { type: 'json' };
import aws from './aws/integration.json' with { type: 'json' };
import azure from './azure/integration.json' with { type: 'json' };
import blacksmith from './blacksmith/integration.json' with { type: 'json' };
import blender from './blender/integration.json' with { type: 'json' };
import calCom from './cal-com/integration.json' with { type: 'json' };
import calendly from './calendly/integration.json' with { type: 'json' };
import canva from './canva/integration.json' with { type: 'json' };
import circleci from './circleci/integration.json' with { type: 'json' };
import clerk from './clerk/integration.json' with { type: 'json' };
import cloudflare from './cloudflare/integration.json' with { type: 'json' };
import composio from './composio/integration.json' with { type: 'json' };
import contextDev from './context-dev/integration.json' with { type: 'json' };
import convex from './convex/integration.json' with { type: 'json' };
import datadog from './datadog/integration.json' with { type: 'json' };
import depot from './depot/integration.json' with { type: 'json' };
import digitalocean from './digitalocean/integration.json' with { type: 'json' };
import dodoPayments from './dodo-payments/integration.json' with { type: 'json' };
import elevenlabs from './elevenlabs/integration.json' with { type: 'json' };
import exa from './exa/integration.json' with { type: 'json' };
import executor from './executor/integration.json' with { type: 'json' };
import firecrawl from './firecrawl/integration.json' with { type: 'json' };
import fly from './fly/integration.json' with { type: 'json' };
import github from './github/integration.json' with { type: 'json' };
import gitlab from './gitlab/integration.json' with { type: 'json' };
import gmail from './gmail/integration.json' with { type: 'json' };
import godot from './godot/integration.json' with { type: 'json' };
import googleCalendar from './google-calendar/integration.json' with { type: 'json' };
import googleChat from './google-chat/integration.json' with { type: 'json' };
import googleCloud from './google-cloud/integration.json' with { type: 'json' };
import googleContacts from './google-contacts/integration.json' with { type: 'json' };
import googleDocs from './google-docs/integration.json' with { type: 'json' };
import googleDrive from './google-drive/integration.json' with { type: 'json' };
import googleSheets from './google-sheets/integration.json' with { type: 'json' };
import googleSlides from './google-slides/integration.json' with { type: 'json' };
import googleTasks from './google-tasks/integration.json' with { type: 'json' };
import huggingface from './huggingface/integration.json' with { type: 'json' };
import kicad from './kicad/integration.json' with { type: 'json' };
import linear from './linear/integration.json' with { type: 'json' };
import make from './make/integration.json' with { type: 'json' };
import metaAds from './meta-ads/integration.json' with { type: 'json' };
import mintlify from './mintlify/integration.json' with { type: 'json' };
import monday from './monday/integration.json' with { type: 'json' };
import monid from './monid/integration.json' with { type: 'json' };
import neon from './neon/integration.json' with { type: 'json' };
import netlify from './netlify/integration.json' with { type: 'json' };
import newrelic from './newrelic/integration.json' with { type: 'json' };
import notion from './notion/integration.json' with { type: 'json' };
import paypal from './paypal/integration.json' with { type: 'json' };
import pcbSimulation from './pcb-simulation/integration.json' with { type: 'json' };
import planetscale from './planetscale/integration.json' with { type: 'json' };
import polar from './polar/integration.json' with { type: 'json' };
import porkbun from './porkbun/integration.json' with { type: 'json' };
import posthog from './posthog/integration.json' with { type: 'json' };
import postman from './postman/integration.json' with { type: 'json' };
import productHunt from './product-hunt/integration.json' with { type: 'json' };
import railway from './railway/integration.json' with { type: 'json' };
import resend from './resend/integration.json' with { type: 'json' };
import sanity from './sanity/integration.json' with { type: 'json' };
import sentry from './sentry/integration.json' with { type: 'json' };
import slack from './slack/integration.json' with { type: 'json' };
import solidcraft from './solidcraft/integration.json' with { type: 'json' };
import statsig from './statsig/integration.json' with { type: 'json' };
import stripe from './stripe/integration.json' with { type: 'json' };
import supabase from './supabase/integration.json' with { type: 'json' };
import treg from './treg/integration.json' with { type: 'json' };
import vercel from './vercel/integration.json' with { type: 'json' };
import webflow from './webflow/integration.json' with { type: 'json' };
import whatsapp from './whatsapp/integration.json' with { type: 'json' };
import workos from './workos/integration.json' with { type: 'json' };
import x from './x/integration.json' with { type: 'json' };
import zapier from './zapier/integration.json' with { type: 'json' };

export type IntegrationComponent =
	| { type: 'cli'; command: string }
	| { type: 'skill'; name: string }
	| { type: 'mcp'; url: string; oauth?: boolean }
	| { type: 'mcp'; command: string; args?: string[] };

/** `id` is bare in the manifest; everywhere else built-in IDs carry `BUILT_IN_PREFIX`. */
export type IntegrationPackage = {
	id: string;
	name: string;
	description: string;
	keywords: string[];
	components: IntegrationComponent[];
	installer?: string;
};

// oxlint-disable-next-line typescript/consistent-type-assertions -- JSON imports widen component type tags to string.
export const integrationCatalog = [
	airtable,
	amplitude,
	atlassian,
	aws,
	azure,
	blacksmith,
	blender,
	calCom,
	calendly,
	canva,
	circleci,
	clerk,
	cloudflare,
	composio,
	contextDev,
	convex,
	datadog,
	depot,
	digitalocean,
	dodoPayments,
	elevenlabs,
	exa,
	executor,
	firecrawl,
	fly,
	github,
	gitlab,
	gmail,
	godot,
	googleCalendar,
	googleChat,
	googleCloud,
	googleContacts,
	googleDocs,
	googleDrive,
	googleSheets,
	googleSlides,
	googleTasks,
	huggingface,
	kicad,
	linear,
	make,
	metaAds,
	mintlify,
	monday,
	monid,
	neon,
	netlify,
	newrelic,
	notion,
	paypal,
	pcbSimulation,
	planetscale,
	polar,
	porkbun,
	posthog,
	postman,
	productHunt,
	railway,
	resend,
	sanity,
	sentry,
	slack,
	solidcraft,
	statsig,
	stripe,
	supabase,
	treg,
	vercel,
	webflow,
	whatsapp,
	workos,
	x,
	zapier
] as readonly IntegrationPackage[];

export const BUILT_IN_PREFIX = 'built-in:';
export const CUSTOM_PREFIX = 'custom:';
export const CUSTOM_LOCAL_PREFIX = `${CUSTOM_PREFIX}local:`;

export function matchesIntegration(entry: IntegrationPackage, keywords: string[]) {
	const text =
		`${entry.id} ${entry.name} ${entry.description} ${entry.keywords.join(' ')}`.toLowerCase();

	return keywords.every((keyword) => text.includes(keyword));
}

export const MAX_INTEGRATION_ID_LENGTH = 40;

/** Checks the part of a custom or local integration ID after its prefix. */
export function validIntegrationId(id: string) {
	return id.length <= MAX_INTEGRATION_ID_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
}

export function parseIntegrationId(value: string) {
	const [scope, first, second, ...rest] = value.split(':');

	if (scope !== 'built-in' && scope !== 'custom') return null;
	const local = first === 'local' && second !== undefined;
	const id = local ? second : first;

	if (rest.length || (!local && second !== undefined) || !id || !validIntegrationId(id)) {
		return null;
	}

	return { scope, local, id };
}

export function integrationSlug(name: string) {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, MAX_INTEGRATION_ID_LENGTH)
		.replace(/^-+|-+$/g, '');
}

export function builtInId({ id }: Pick<IntegrationPackage, 'id'>) {
	const entry = integrationCatalog.find((candidate) => candidate.id === id);
	const local = entry ? hasLocalMcp(entry) : false;

	return `${BUILT_IN_PREFIX}${local ? 'local:' : ''}${id}`;
}

export function builtInIntegration(id: string | undefined) {
	return integrationCatalog.find((integration) => builtInId(integration) === id);
}

/** Built-in rows have no `name` of their own. */
export function mcpServerName({ integrationId, name }: { integrationId: string; name?: string }) {
	return name ?? builtInIntegration(integrationId)?.name ?? integrationId;
}

/** `integrationId` is prefixed and is also the MCP server ID. */
export type RemoteMcpIntegration = IntegrationPackage & {
	integrationId: string;
	url: string;
	oauth: boolean;
};

export function integrationEnabled(
	preferences: { id: string; enabled: boolean }[] | undefined,
	id: string
) {
	return preferences?.find((preference) => preference.id === id)?.enabled ?? true;
}

export function installsSoftware({ installer }: Pick<IntegrationPackage, 'installer'>) {
	return Boolean(installer && installer !== github.installer);
}

export function hasRemoteMcp({ components }: Pick<IntegrationPackage, 'components'>) {
	return components.some((component) => component.type === 'mcp' && 'url' in component);
}

export function hasLocalMcp({ components }: Pick<IntegrationPackage, 'components'>) {
	return components.some((component) => component.type === 'mcp' && 'command' in component);
}

const remoteMcpCatalog: RemoteMcpIntegration[] = integrationCatalog.flatMap((integration) =>
	integration.components.flatMap((component) =>
		component.type === 'mcp' && 'url' in component
			? [
					{
						...integration,
						integrationId: builtInId(integration),
						url: component.url,
						oauth: component.oauth === true
					}
				]
			: []
	)
);

export function remoteMcpIntegration(id: string | undefined) {
	return remoteMcpCatalog.find((integration) => integration.integrationId === id);
}
