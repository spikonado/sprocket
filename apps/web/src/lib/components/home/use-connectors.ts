import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { convexClientErrorMessage } from '$lib/convex-error';
import type {
	ConnectorStatus,
	IntegrationBundleStatus,
	LocalApi,
	ToolInstall
} from '$lib/types/sprocket';

const INSTALL_POLL_MS = 2000;
const UPDATE_POLL_MS = 10 * 60_000;
const INTEGRATIONS_LOAD_ERROR = "Couldn't check integrations on this computer.";

export const caughtMessage = z
	.instanceof(Error)
	.transform((error) => convexClientErrorMessage(error) ?? '')
	.catch('');

export function usePolledStatus<T>(
	fetchStatus: (() => Promise<T>) | null,
	pollMs: (status: T | null) => number | null,
	failureMessage: string
) {
	const [status, setCurrentStatus] = useState<T | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	// Bumped by every write so a fetch that started before it can't restore older state.
	const generation = useRef(0);

	const setStatus = useCallback((next: T | null | ((current: T | null) => T | null)) => {
		generation.current += 1;
		setCurrentStatus(next);
		setChecking(false);
	}, []);

	const reload = useCallback(async () => {
		if (!fetchStatus) return;
		const started = generation.current;
		setChecking(true);

		try {
			const fetched = await fetchStatus();

			if (generation.current !== started) return;
			setCurrentStatus(fetched);
			setLoadError(null);
		} catch (caught) {
			if (generation.current === started) {
				setLoadError(caughtMessage.parse(caught) || failureMessage);
			}
		} finally {
			if (generation.current === started) setChecking(false);
		}
	}, [fetchStatus, failureMessage]);

	useEffect(() => {
		setCurrentStatus(null);
		setLoadError(null);
		setChecking(false);
		void reload();

		return () => {
			generation.current += 1;
		};
	}, [reload]);

	const interval = pollMs(status);

	useEffect(() => {
		if (interval === null) return;
		const timer = setInterval(() => void reload(), interval);

		return () => clearInterval(timer);
	}, [interval, reload]);

	return { status, setStatus, loadError, checking, reload };
}

export function pollWhileInstalling(status: { install: ToolInstall } | null) {
	return status?.install.state === 'installing' ? INSTALL_POLL_MS : null;
}

function pollInstallations(statuses: { state: string }[] | null) {
	return statuses?.some((status) => status.state === 'installing')
		? INSTALL_POLL_MS
		: UPDATE_POLL_MS;
}

export function useConnectors(
	userId: string | null,
	localApi: Pick<LocalApi, 'fetchConnectors'> | null
) {
	const fetchConnectors = useMemo(
		() => (localApi && userId ? () => localApi.fetchConnectors(userId) : null),
		[localApi, userId]
	);

	const {
		status: connectors,
		setStatus: setConnectors,
		loadError
	} = usePolledStatus(fetchConnectors, pollInstallations, INTEGRATIONS_LOAD_ERROR);

	const replace = useCallback(
		(status: ConnectorStatus) => {
			setConnectors(
				(current) =>
					current && current.map((connector) => (connector.id === status.id ? status : connector))
			);
		},
		[setConnectors]
	);

	return { connectors, loadError, replace };
}

export function useIntegrationBundles(
	userId: string,
	localApi: Pick<LocalApi, 'fetchIntegrationBundles'> | null
) {
	const fetchBundles = useMemo(
		() => (localApi ? () => localApi.fetchIntegrationBundles(userId) : null),
		[localApi, userId]
	);

	const {
		status: bundles,
		setStatus,
		loadError,
		reload
	} = usePolledStatus(fetchBundles, pollInstallations, INTEGRATIONS_LOAD_ERROR);

	const replace = (next: IntegrationBundleStatus) =>
		setStatus(
			(current) => current && current.map((bundle) => (bundle.id === next.id ? next : bundle))
		);

	return { bundles, loadError, replace, reload };
}
