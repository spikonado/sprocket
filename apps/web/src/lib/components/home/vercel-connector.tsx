import { useCallback, type ReactNode } from 'react';
import vercel from '../../../../../../integrations/vercel/integration.json';
import type { LocalApi, VercelStatus } from '$lib/types/sprocket';
import { ConnectorPanel, useOnConnected } from './connector-parts';
import type { SignInApi } from './device-sign-in';
import { pollWhileInstalling, usePolledStatus } from './use-connectors';

export type VercelApi = SignInApi & Pick<LocalApi, 'fetchVercelStatus'>;

export default function VercelConnector({
	userId,
	localApi,
	onConnected,
	actions
}: {
	userId: string;
	localApi: VercelApi;
	onConnected?: () => void;
	actions?: ReactNode;
}) {
	const fetchStatus = useCallback(() => localApi.fetchVercelStatus(userId), [localApi, userId]);

	const { status, loadError } = usePolledStatus(
		fetchStatus,
		pollWhileInstalling,
		"Couldn't check Vercel on this computer."
	);

	const account = status?.install.state === 'installed' ? status.account : null;

	useOnConnected(account?.state === 'signedIn', onConnected);

	return (
		<ConnectorPanel
			logo={<VercelMark />}
			name="Vercel"
			description={account ? accountDetail(account) : vercel.description}
			actions={actions}
			error={loadError ?? (status?.install.state === 'failed' ? status.install.error : null)}
		/>
	);
}

function accountDetail(account: VercelStatus['account']) {
	if (account.state === 'problem') return account.error;

	if (account.state === 'signedOut') return 'Not signed in';

	return account.source === 'cli'
		? `Signed in as ${account.login}`
		: `Signed in as ${account.login} with VERCEL_TOKEN`;
}

export function VercelMark() {
	return (
		<svg viewBox="0 0 76 65" fill="currentColor" aria-hidden="true" className="p-[14%]">
			<path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
		</svg>
	);
}
