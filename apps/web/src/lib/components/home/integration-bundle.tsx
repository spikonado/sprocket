import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { IntegrationBundleStatus, LocalApi } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	primaryButtonClass,
	rowSecondaryButtonClass,
	unloadedState,
	useConnectorAction,
	type ConnectorState
} from './connector-parts';

export type IntegrationSoftwareApi = Pick<
	LocalApi,
	'fetchIntegrationBundles' | 'installIntegration' | 'uninstallIntegration'
>;

export function bundleState(bundle: IntegrationBundleStatus): ConnectorState {
	switch (bundle.state) {
		case 'notInstalled':
			return { tone: 'attention', label: 'Needs software' };
		case 'installing':
			return { tone: 'working', label: 'Installing…' };
		case 'failed':
			return { tone: 'attention', label: 'Install failed' };
		case 'needsAuth':
			return { tone: 'attention', label: 'Needs sign-in' };
		case 'ready':
			return { tone: 'ready', label: 'Ready' };
	}
}

export function IntegrationSoftware({
	userId,
	localApi,
	id,
	name,
	description,
	logo,
	bundle,
	loadError,
	onChange,
	children
}: {
	userId: string;
	localApi: IntegrationSoftwareApi;
	id: string;
	name: string;
	description: string;
	logo: ReactNode;
	bundle: IntegrationBundleStatus | undefined;
	loadError: string | null;
	onChange: (bundle: IntegrationBundleStatus) => void;
	children?: ReactNode;
}) {
	const { pending, error, act } = useConnectorAction<'install' | 'uninstall'>(name);
	const installing = bundle?.state === 'installing';
	const installed = bundle?.state === 'ready' || bundle?.state === 'needsAuth';
	const busy = pending !== null || installing;

	const uninstall = (
		<button
			type="button"
			className={rowSecondaryButtonClass}
			disabled={busy}
			onClick={() =>
				void act('uninstall', async () => onChange(await localApi.uninstallIntegration(userId, id)))
			}
		>
			Uninstall from this computer
		</button>
	);

	if (installed && children) {
		return (
			<div className="space-y-3">
				{children}
				<div className="flex flex-wrap items-center justify-between gap-3 px-1 text-[12px]">
					<p className="text-muted-foreground">
						Uninstalling keeps your sign-in and account setting.
					</p>
					{uninstall}
				</div>
				{error && (
					<p role="alert" className="text-destructive text-[12px]">
						{error}
					</p>
				)}
			</div>
		);
	}

	return (
		<ConnectorPanel
			logo={logo}
			name={name}
			description={description}
			state={bundle ? bundleState(bundle) : unloadedState(loadError)}
			error={error ?? bundle?.error ?? loadError}
			actions={
				bundle &&
				!installed && (
					<button
						type="button"
						className={primaryButtonClass}
						disabled={busy}
						onClick={() =>
							void act('install', async () =>
								onChange(await localApi.installIntegration(userId, id))
							)
						}
					>
						{installing && <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />}
						{installing ? 'Installing…' : 'Install software'}
					</button>
				)
			}
			footer={
				installed
					? { info: bundle.version ?? 'Installed on this computer', actions: uninstall }
					: undefined
			}
		/>
	);
}
