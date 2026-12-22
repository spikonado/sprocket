import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { convexClientErrorMessage } from '$lib/convex-error';
import type {
	IntegrationBundleStatus,
	LocalApi,
	ProviderCliUpdate,
	ToolInstall
} from '$lib/types/sprocket';

const INSTALL_POLL_MS = 2000;
const UPDATE_POLL_MS = 10 * 60_000;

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
	return statuses?.some((status) => status.state === 'installing' || status.state === 'signingIn')
		? INSTALL_POLL_MS
		: UPDATE_POLL_MS;
}

export function useIntegrationBundles(
	userId: string | null,
	localApi: Pick<LocalApi, 'fetchIntegrationBundles'> | null
) {
	const fetchBundles = useMemo(
		() => (localApi && userId ? () => localApi.fetchIntegrationBundles(userId) : null),
		[localApi, userId]
	);

	const {
		status: bundles,
		setStatus,
		loadError,
		reload
	} = usePolledStatus(
		fetchBundles,
		pollInstallations,
		"Couldn't check integrations on this computer."
	);

	const replace = (next: IntegrationBundleStatus) =>
		setStatus(
			(current) => current && current.map((bundle) => (bundle.id === next.id ? next : bundle))
		);

	return { bundles, loadError, replace, reload };
}

export function useProviderCliUpdates(
	userId: string | null,
	localApi: Pick<LocalApi, 'fetchProviderCliUpdates'> | null
) {
	const fetchClis = useMemo(
		() => (localApi && userId ? () => localApi.fetchProviderCliUpdates(userId) : null),
		[localApi, userId]
	);

	const {
		status: clis,
		setStatus,
		loadError
	} = usePolledStatus(
		fetchClis,
		(statuses) => (statuses?.some((cli) => cli.installing) ? INSTALL_POLL_MS : UPDATE_POLL_MS),
		"Couldn't check provider CLIs on this computer."
	);

	const replace = (next: ProviderCliUpdate) =>
		setStatus((current) => current && current.map((cli) => (cli.id === next.id ? next : cli)));

	return { clis, loadError, replace };
}
