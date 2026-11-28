import kicad from '../../../../../../integrations/kicad/integration.json' with { type: 'json' };
import { useOnConnected } from './connector-parts';
import { IntegrationSoftware, type IntegrationSoftwareApi } from './integration-bundle';
import { useIntegrationBundles } from './use-connectors';

export function KiCadLogo() {
	return <img src={`${import.meta.env.BASE_URL}kicad.svg`} alt="" />;
}

export default function KiCadConnector({
	userId,
	localApi,
	onConnected
}: {
	userId: string;
	localApi: IntegrationSoftwareApi;
	onConnected?: () => void;
}) {
	const { bundles, loadError, replace } = useIntegrationBundles(userId, localApi);
	const bundle = bundles?.find((entry) => entry.id === kicad.id);
	useOnConnected(bundle?.state === 'ready', onConnected);

	return (
		<IntegrationSoftware
			userId={userId}
			localApi={localApi}
			id={kicad.id}
			name={kicad.name}
			description={kicad.description}
			logo={<KiCadLogo />}
			bundle={bundle}
			loadError={loadError}
			onChange={replace}
		/>
	);
}
