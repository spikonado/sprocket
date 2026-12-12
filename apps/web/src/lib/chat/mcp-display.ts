import {
	builtInIntegration,
	integrationCatalog,
	parseIntegrationId
} from '../../../../../integrations/catalog';

function humanizeSlug(slug: string): string {
	const humanized = slug
		.split(/[-_]+/)
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(' ');

	return humanized || slug;
}

type ResolvedMcpServer = {
	name: string;
	integrationId?: string;
};

export function resolveMcpServer(serverId: string): ResolvedMcpServer {
	const builtIn =
		builtInIntegration(serverId) ?? integrationCatalog.find((entry) => entry.id === serverId);

	if (builtIn) return { name: builtIn.name, integrationId: builtIn.id };

	const parsed = parseIntegrationId(serverId);

	return { name: humanizeSlug(parsed ? parsed.id : serverId) };
}
