import { useAction, type ConvexReactClient } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '@convex/_generated/api';
import { CUSTOM_PREFIX, mcpServerName } from '../../../../../../integrations/catalog';
import type { LocalApi, McpConnector, NewMcpConnector } from '$lib/types/sprocket';

export type RemoteMcpServer = FunctionReturnType<typeof api.mcpServers.listMine>[number];

/**
 * Resolves with the server once `done` accepts it, `undefined` meaning removed, or with
 * `'timeout'` after `timeoutMs`. Rejects when `signal` aborts.
 */
export function waitForServer(
	convex: ConvexReactClient,
	integrationId: string,
	done: (server: RemoteMcpServer | undefined) => boolean,
	{ signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number } = {}
) {
	return new Promise<RemoteMcpServer | undefined | 'timeout'>((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);

			return;
		}

		const watch = convex.watchQuery(api.mcpServers.listMine, {});

		const timer =
			timeoutMs === undefined ? undefined : setTimeout(() => finish('timeout'), timeoutMs);

		const onAbort = () => {
			stop();
			reject(signal?.reason);
		};

		const stop = () => {
			unsubscribe();
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
		};

		const finish = (result: RemoteMcpServer | undefined | 'timeout') => {
			stop();
			resolve(result);
		};

		const check = () => {
			try {
				const servers = watch.localQueryResult();

				if (servers === undefined) return;
				const server = servers.find((server) => server.integrationId === integrationId);

				if (done(server)) finish(server);
			} catch (caught) {
				stop();
				reject(caught);
			}
		};

		const unsubscribe = watch.onUpdate(check);
		signal?.addEventListener('abort', onAbort, { once: true });
		check();
	});
}

export function remoteMcpConnector(server: RemoteMcpServer): McpConnector {
	return {
		id: server.integrationId,
		name: mcpServerName(server),
		transport: { type: 'http', url: server.url, headers: server.headerNames }
	};
}

export function isRemoteMcpUrl(value: string): boolean {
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
