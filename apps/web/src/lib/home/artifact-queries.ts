import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { usePaginatedQuery_experimental as usePaginatedQueryResult } from 'convex/react';
import { api } from '@convex/_generated/api';
import { artifactPreviewType } from '$lib/chat/artifact-preview';
import type { ArtifactContent, ArtifactEntry } from '$lib/chat/artifacts';
import type { LocalApi } from '$lib/types/sprocket';

const ARTIFACT_PAGE_SIZE = 50;

export type ArtifactList = {
	artifacts: ArtifactEntry[];
	loading: boolean;
	error: string | null;
};

/** Loads every page, so artifact cards in the transcript resolve against the full list. */
export function useArtifactList(repositoryKey: string | null): ArtifactList {
	const query = usePaginatedQueryResult({
		query: api.artifacts.listArtifactMetadata,
		args: repositoryKey === null ? 'skip' : { repositoryKey },
		initialNumItems: ARTIFACT_PAGE_SIZE
	});

	const { data, canLoadMore, loadMore } = query;

	useEffect(() => {
		if (canLoadMore) loadMore(ARTIFACT_PAGE_SIZE);
	}, [canLoadMore, loadMore]);

	const artifacts = useMemo(
		() =>
			(data ?? []).map(({ _id, title }) => ({
				key: _id,
				title,
				artifactType: artifactPreviewType(title)
			})),
		[data]
	);

	if (repositoryKey === null) return { artifacts: [], loading: false, error: null };

	return {
		artifacts,
		loading: query.isLoading || canLoadMore,
		error: query.error?.message ?? null
	};
}

export function useArtifactContents(
	localApi: Pick<LocalApi, 'openArtifact' | 'watchArtifactSync'> | null,
	userId: string | null,
	repositoryKey: string | null,
	keys: readonly string[]
): ReadonlyMap<string, ArtifactContent> {
	const keysKey = keys.join('\0');

	const session = useMemo(
		() => ({
			api: localApi,
			scope: userId && repositoryKey ? { userId, repositoryKey } : null,
			requests: new Map<string, AbortController>()
		}),
		[localApi, userId, repositoryKey]
	);

	const [contents, setContents] = useState<{
		session: typeof session;
		values: ReadonlyMap<string, ArtifactContent>;
	} | null>(null);

	const load = useEffectEvent((key: string) => {
		if (!session.api || !session.scope) return;
		session.requests.get(key)?.abort();
		const controller = new AbortController();
		session.requests.set(key, controller);

		function update(content: ArtifactContent) {
			if (controller.signal.aborted) return;
			setContents((current) => ({
				session,
				values: new Map(current?.session === session ? current.values : []).set(key, content)
			}));
		}

		void session.api.openArtifact({ ...session.scope, artifactId: key }, controller.signal).then(
			(artifact) =>
				update(
					artifact
						? { status: 'ready', content: artifact.content, localPath: artifact.localPath }
						: { status: 'error', error: 'Artifact not found.' }
				),
			(error) =>
				update({ status: 'error', error: error instanceof Error ? error.message : String(error) })
		);
	});

	useEffect(() => {
		if (!session.api || !session.scope) return;
		const controller = new AbortController();

		void session.api.watchArtifactSync(session.scope, {
			signal: controller.signal,
			onEvent: ({ artifactIds }) => {
				if (controller.signal.aborted) return;

				for (const key of artifactIds.length ? artifactIds : session.requests.keys()) {
					if (session.requests.has(key)) load(key);
				}
			},
			onError: () => {}
		});

		return () => {
			controller.abort();

			for (const request of session.requests.values()) request.abort();
			session.requests.clear();
		};
	}, [session]);

	useEffect(() => {
		const shown = new Set(keysKey ? keysKey.split('\0') : []);

		for (const [key, request] of session.requests) {
			if (shown.has(key)) continue;
			request.abort();
			session.requests.delete(key);
		}

		setContents((current) => {
			if (current?.session !== session) return null;
			const values = new Map([...current.values].filter(([key]) => shown.has(key)));

			return values.size === current.values.size ? current : { session, values };
		});

		for (const key of shown) {
			if (!session.requests.has(key)) load(key);
		}
	}, [session, keysKey]);

	return new Map(
		keys.map((key): [string, ArtifactContent] => {
			if (!session.api || !session.scope) {
				return [
					key,
					{ status: 'error', error: 'Connect to a running Sprocket server to open artifacts.' }
				];
			}

			return [
				key,
				contents?.session === session
					? (contents.values.get(key) ?? { status: 'loading' })
					: { status: 'loading' }
			];
		})
	);
}
