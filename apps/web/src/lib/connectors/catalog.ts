import { remoteMcpCatalog, type RemoteMcpIntegration } from '../../../../../integrations/catalog';

export const connectorCatalog = remoteMcpCatalog;

export type CatalogConnector = RemoteMcpIntegration;

export function catalogConnector(id: string | undefined) {
	return connectorCatalog.find((connector) => connector.id === id);
}
