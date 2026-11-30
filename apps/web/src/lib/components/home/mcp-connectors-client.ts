import { useAction, type ConvexReactClient } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '@convex/_generated/api';
import { CUSTOM_PREFIX, remoteMcpIntegration } from '../../../../../../integrations/catalog';
import type { LocalApi, McpConnector, NewMcpConnector } from '$lib/types/sprocket';

export type RemoteMcpServer = FunctionReturnType<typeof api.mcpServers.listMine>[number];

export function waitForMcpConnector(convex: ConvexReactClient, integrationId: string) {
	return new Promise<RemoteMcpServer>((resolve, reject) => {
		const watch = convex.watchQuery(api.mcpServers.listMine, {});

		const check = () => {
			try {
				const server = watch
					.localQueryResult()
					?.find((server) => server.integrationId === integrationId);

				if (server) {
					unsubscribe();
					resolve(server);
				}
			} catch (caught) {
				unsubscribe();
				reject(caught);
			}
		};

		const unsubscribe = watch.onUpdate(check);
		check();
	});
}

export function remoteMcpConnector(server: RemoteMcpServer): McpConnector {
	const catalog = remoteMcpIntegration(server.integrationId);

	return {
		id: catalog?.serverId ?? server.integrationId,
		name: catalog?.name ?? server.name ?? server.integrationId,
		transport: { type: 'http', url: server.url, headers: server.headerNames }
	};
}

function isRemoteMcpUrl(value: string): boolean {
	const url = new URL(value);

	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new Error('MCP server URLs must use http or https.');
	}

	return !(
		url.hostname === 'localhost' ||
		url.hostname === '[::1]' ||
		/^127\.\d+\.\d+\.\d+$/.test(url.hostname)
	);
}

export type AddedConnector =
	{ type: 'local'; connector: McpConnector } | { type: 'remote'; integrationId: string };

export function useAddMcpConnector(
	userId: string,
	localApi: Pick<LocalApi, 'addMcpConnector'> | null
) {
	const addRemote = useAction(api.mcpServers.add);

	return async (connector: NewMcpConnector): Promise<AddedConnector> => {
		if (connector.transport.type === 'http' && isRemoteMcpUrl(connector.transport.url)) {
			const integrationId = `${CUSTOM_PREFIX}${connector.id}`;

			await addRemote({
				integrationId,
				name: connector.name,
				url: connector.transport.url,
				headers: connector.transport.headers
			});

			return { type: 'remote', integrationId };
		}

		if (!localApi) throw new Error('Open Sprocket on this computer to add a local integration.');

		return { type: 'local', connector: await localApi.addMcpConnector(userId, connector) };
	};
}
