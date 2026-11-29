import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { IntegrationBundleStatus, LocalApi } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction
} from './connector-parts';

export type IntegrationSoftwareApi = Pick<
	LocalApi,
	| 'fetchIntegrationBundles'
	| 'installIntegration'
	| 'uninstallIntegration'
	| 'setIntegrationEnabled'
>;

type SoftwareActionProps = {
	userId: string;
	localApi: IntegrationSoftwareApi | null;
	id: string;
	name: string;
	bundle: IntegrationBundleStatus | undefined;
	onChange: (bundle: IntegrationBundleStatus) => void;
};

function isInstalled(bundle: IntegrationBundleStatus | undefined) {
	return bundle?.state === 'ready' || bundle?.state === 'needsAuth';
}

export function IntegrationSoftwareAction({
	userId,
	localApi,
	id,
	name,
	bundle,
	onChange
}: SoftwareActionProps) {
	const { pending, error, act } = useConnectorAction<'install' | 'uninstall'>(name);
	const installing = bundle?.state === 'installing';
	const installed = isInstalled(bundle);
	const busy = pending !== null || installing;

	return (
		<div className="flex min-w-0 flex-col items-end gap-1.5">
			<button
				type="button"
				className={installed ? secondaryButtonClass : primaryButtonClass}
				disabled={!localApi || !bundle || busy}
				onClick={() => {
					if (!localApi) return;
					void act(installed ? 'uninstall' : 'install', async () => {
						if (!installed) await localApi.setIntegrationEnabled(userId, id, true);
						onChange(
							await (installed
								? localApi.uninstallIntegration(userId, id)
								: localApi.installIntegration(userId, id))
						);
					});
				}}
			>
				{busy && (
					<LoaderCircle
						className="size-3.5 animate-spin motion-reduce:animate-none"
						aria-hidden="true"
					/>
				)}
				{installing || pending === 'install'
					? 'Installing…'
					: pending === 'uninstall'
						? 'Uninstalling…'
						: installed
							? 'Uninstall'
							: 'Install'}
			</button>
			{(error ?? bundle?.error) && (
				<p role="alert" className="text-destructive max-w-64 text-right text-[12px]">
					{error ?? bundle?.error}
				</p>
			)}
		</div>
	);
}

export function IntegrationSoftware({
	description,
	logo,
	loadError,
	enablement,
	software,
	children,
	...props
}: SoftwareActionProps & {
	description: string;
	logo: ReactNode;
	loadError: string | null;
	enablement?: ReactNode;
	software: boolean;
	children?: (actions: ReactNode) => ReactNode;
}) {
	const actions = (
		<>
			{enablement}
			{software && <IntegrationSoftwareAction {...props} />}
		</>
	);

	if ((!software || isInstalled(props.bundle)) && children) return children(actions);

	return (
		<ConnectorPanel
			logo={logo}
			name={props.name}
			description={description}
			error={loadError}
			actions={actions}
		/>
	);
}
