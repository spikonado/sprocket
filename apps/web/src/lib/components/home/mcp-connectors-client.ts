import { useAction, type ConvexReactClient } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '@convex/_generated/api';
import { CUSTOM_PREFIX, mcpServerName } from '../../../../../../integrations/catalog';
import type { LocalApi, McpConnector, NewMcpConnector } from '$lib/types/sprocket';

export type RemoteMcpServer = FunctionReturnType<typeof api.mcpServers.listMine>[number];

export function waitForMcpConnector(
	convex: ConvexReactClient,
	integrationId: string,
	signal?: AbortSignal
) {
	return new Promise<RemoteMcpServer>((resolve, reject) => {
		const watch = convex.watchQuery(api.mcpServers.listMine, {});

		const abort = () => {
			unsubscribe();
			reject(new Error('Sign-in was canceled.'));
		};

		const check = () => {
			try {
				const server = watch
					.localQueryResult()
					?.find((server) => server.integrationId === integrationId);

				if (server) {
					unsubscribe();
					signal?.removeEventListener('abort', abort);
					resolve(server);
				}
			} catch (caught) {
				unsubscribe();
				signal?.removeEventListener('abort', abort);
				reject(caught);
			}
		};

		const unsubscribe = watch.onUpdate(check);
		signal?.addEventListener('abort', abort, { once: true });

		if (signal?.aborted) abort();
		check();
	});
}

export function waitForMcpAuthorization(
	convex: ConvexReactClient,
	integrationId: string,
	loginWindow: Window | null,
	signal?: AbortSignal
) {
	return new Promise<void>((resolve, reject) => {
		let settled = false;
		const watch = convex.watchQuery(api.mcpServers.listMine, {});

		const finish = (error?: Error) => {
			if (settled) return;
			settled = true;
			unsubscribe();
			clearInterval(closedTimer);
			clearTimeout(timeout);
			signal?.removeEventListener('abort', abort);

			if (error) reject(error);
			else resolve();
		};

		const check = () => {
			try {
				const servers = watch.localQueryResult();

				if (!servers) return;
				const server = servers.find((server) => server.integrationId === integrationId);

				if (!server) finish(new Error('Sign-in failed or was canceled.'));
				else if (server.status === 'connected') finish();
			} catch (caught) {
				finish(caught instanceof Error ? caught : new Error('Couldn’t check sign-in.'));
			}
		};

		const unsubscribe = watch.onUpdate(check);

		const closedTimer = setInterval(() => {
			if (loginWindow?.closed) {
				check();
				finish(new Error('Sign-in was canceled.'));
			}
		}, 500);

		const timeout = setTimeout(() => finish(new Error('Sign-in timed out.')), 10 * 60 * 1_000);
		const abort = () => finish(new Error('Sign-in was canceled.'));
		signal?.addEventListener('abort', abort, { once: true });

		if (signal?.aborted) abort();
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
