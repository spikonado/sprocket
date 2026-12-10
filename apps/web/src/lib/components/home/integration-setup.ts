import { useEffect, useRef, useState } from 'react';
import type { IntegrationBundleStatus, IntegrationSetup, LocalApi } from '$lib/types/sprocket';
import type { OpenSignIn } from './sign-in-browser';

export type IntegrationSetupApi = Pick<
	LocalApi,
	| 'startIntegrationSetup'
	| 'fetchIntegrationSetup'
	| 'completeIntegrationSetup'
	| 'cancelIntegrationSetup'
	| 'submitIntegrationSetupInput'
	| 'fetchIntegrationBundles'
>;

export function setupPending(setup: IntegrationSetup | null) {
	return setup !== null && setup.state !== 'completed' && setup.state !== 'failed';
}

export function useIntegrationSetup(
	localApi: IntegrationSetupApi | null,
	userId: string,
	integrationId: string,
	onChange: (bundle: IntegrationBundleStatus) => void
) {
	const [setup, setSetup] = useState<IntegrationSetup | null>(null);
	const [loading, setLoading] = useState(true);
	const current = useRef<IntegrationSetup | null>(null);
	const request = useRef<Promise<IntegrationSetup> | null>(null);

	function receive(next: IntegrationSetup | null) {
		current.current = next;
		setSetup(next);
	}

	async function refresh() {
		if (!localApi) return;
		const bundles = await localApi.fetchIntegrationBundles(userId);
		const bundle = bundles.find((bundle) => bundle.id === integrationId);

		if (bundle) onChange(bundle);
	}

	useEffect(() => {
		let detached = false;

		if (!localApi) {
			setLoading(false);

			return;
		}

		void localApi.fetchIntegrationSetup(userId, integrationId).then(
			(next) => {
				if (detached || request.current) return;
				receive(next);
				setLoading(false);
			},
			() => {
				if (!detached) setLoading(false);
			}
		);

		return () => {
			detached = true;
		};
	}, [localApi, userId, integrationId]);

	async function run(openSignIn: OpenSignIn, signal: AbortSignal) {
		if (!localApi) throw new Error('Open Sprocket on this computer to install software.');
		request.current = localApi.startIntegrationSetup(userId, integrationId);
		let next = await request.current;
		receive(next);
		signal.throwIfAborted();

		while (setupPending(next) && next.state !== 'awaitingRemote') {
			let signInFailure: { error: unknown } | undefined;

			if (next.state === 'waiting' && next.url) {
				try {
					await openSignIn(next.url);
				} catch (error) {
					signInFailure = { error };
				}
			}

			if (!signInFailure) await new Promise((resolve) => setTimeout(resolve, 1_000));
			signal.throwIfAborted();
			const before = current.current;
			const polled = await localApi.fetchIntegrationSetup(userId, integrationId);
			signal.throwIfAborted();

			if (current.current !== before && current.current) {
				next = current.current;
				continue;
			}

			if (!polled || polled.id !== next.id) throw new Error('Installation is no longer active.');
			next = polled;
			receive(next);

			if (signInFailure && setupPending(next) && next.state !== 'awaitingRemote') {
				throw signInFailure.error;
			}
		}

		if (next.state === 'failed') {
			await refresh();
			throw new Error(next.error ?? 'Couldn’t install integration.');
		}

		if (next.state === 'completed') await refresh();
	}

	async function complete() {
		const active = current.current;

		if (active?.state === 'completed') return;

		if (!localApi || active?.state !== 'awaitingRemote') {
			throw new Error('Installation is no longer waiting for remote sign-in.');
		}

		const next = await localApi.completeIntegrationSetup(userId, integrationId, active.id);
		receive(next);

		if (next.state !== 'completed') throw new Error(next.error ?? 'Couldn’t finish installation.');
	}

	async function submitInput(value: string) {
		const active = current.current;

		if (!localApi || active?.state !== 'waiting' || !active.inputPrompt) {
			throw new Error('Installation is no longer waiting for input.');
		}

		const next = await localApi.submitIntegrationSetupInput(
			userId,
			integrationId,
			active.id,
			value
		);

		if (current.current === active) receive(next);
	}

	async function cancel() {
		await request.current?.catch(() => {});
		const active = current.current;

		if (localApi && active && setupPending(active)) {
			receive(await localApi.cancelIntegrationSetup(userId, integrationId, active.id));
		}

		await refresh();
	}

	return { setup, loading, run, complete, cancel, refresh, submitInput };
}
