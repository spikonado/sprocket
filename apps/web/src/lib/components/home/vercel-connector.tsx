import { useCallback, type ReactNode } from 'react';
import vercel from '../../../../../../integrations/vercel/integration.json';
import type { LocalApi, VercelStatus } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction,
	useOnConnected
} from './connector-parts';
import { DeviceSignInPanel, useDeviceSignIn, type SignInApi } from './device-sign-in';
import { pollWhileInstalling, usePolledStatus } from './use-connectors';

export type VercelApi = SignInApi & Pick<LocalApi, 'fetchVercelStatus' | 'signOutVercel'>;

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

	const { status, setStatus, loadError, reload } = usePolledStatus(
		fetchStatus,
		pollWhileInstalling,
		"Couldn't check Vercel on this computer."
	);

	const signIn = useDeviceSignIn(localApi, userId, { connector: 'vercel' }, () => void reload());
	const { pending, error, act } = useConnectorAction<'signOut'>('Vercel');
	const account = status?.install.state === 'installed' ? status.account : null;
	const busy = pending !== null;

	useOnConnected(account?.state === 'signedIn', onConnected);

	let action = null;

	if (account?.state === 'signedIn' && account.source === 'cli') {
		action = (
			<button
				type="button"
				className={secondaryButtonClass}
				disabled={busy}
				onClick={() =>
					void act('signOut', async () => setStatus(await localApi.signOutVercel(userId)))
				}
			>
				Sign out
			</button>
		);
	} else if (account && account.state !== 'signedIn' && !signIn.running) {
		action = (
			<button
				type="button"
				className={primaryButtonClass}
				disabled={busy}
				onClick={() => void signIn.start()}
			>
				Sign in
			</button>
		);
	}

	return (
		<ConnectorPanel
			logo={<VercelMark />}
			name="Vercel"
			description={account ? accountDetail(account) : vercel.description}
			actions={
				<>
					{actions}
					{action}
				</>
			}
			error={
				error ?? loadError ?? (status?.install.state === 'failed' ? status.install.error : null)
			}
		>
			{signIn.status.state !== 'idle' && (
				<div className="-mt-3 px-5 pb-5">
					<DeviceSignInPanel status={signIn.status} onCancel={() => void signIn.cancel()} />
				</div>
			)}
		</ConnectorPanel>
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
