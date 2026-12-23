import { useEffect, useRef, useState } from 'react';
import { usePageVisible } from '$lib/page-visibility';
import type { LocalApi, WorkspaceFileTarget } from '$lib/types/sprocket';

const RECONNECT_MS = 1_000;

export type FileVersionApi = Pick<LocalApi, 'watchWorkspaceFile'>;

/** Null until the file changes on disk after the viewer opened it. */
export function useFileVersion(
	api: FileVersionApi | null,
	file: WorkspaceFileTarget,
	active: boolean
) {
	const visible = usePageVisible();
	const [version, setVersion] = useState<string | null>(null);
	const baselineRef = useRef<string | null>(null);

	useEffect(() => {
		baselineRef.current = null;
		setVersion(null);
	}, [file.workspacePath, file.path]);

	useEffect(() => {
		if (!api || !active || !visible) return;

		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const watch = async () => {
			try {
				await api.watchWorkspaceFile(
					{ workspacePath: file.workspacePath, path: file.path },
					{
						signal,
						onEvent: (event) => {
							if (event.kind !== 'snapshot') {
								// The viewer failed to load too, so the first snapshot must count as a change.
								baselineRef.current ??= 'unreadable';

								return;
							}

							if (baselineRef.current === null) {
								baselineRef.current = event.version;
							} else if (baselineRef.current !== event.version) {
								baselineRef.current = event.version;
								setVersion(event.version);
							}
						}
					}
				);
			} catch {}

			if (!signal.aborted) timer = setTimeout(watch, RECONNECT_MS);
		};

		void watch();

		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [api, file.workspacePath, file.path, active, visible]);

	return version;
}
