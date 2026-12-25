import type { ViewerStatus } from '$lib/components/home/viewer-status';
import type { SceneViewerClient } from '$lib/kicad-viewer/client';

const RELOAD_DELAY_MS = 500;

type SceneSource = (
	signal: AbortSignal
) => Promise<{ scene: ReadableStream<Uint8Array<ArrayBuffer>>; version: string }>;

/**
 * Loads a scene into a viewer, then reloads whenever the watched version moves past the loaded
 * one. A failed load retries on the next watch snapshot, including after a reconnect.
 */
export class SceneLoader {
	private loadedVersion: string | null = null;
	private state: 'loading' | 'loaded' | 'failed' = 'loading';
	private latest: string | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readonly closed = new AbortController();

	constructor(
		private readonly client: SceneViewerClient,
		private readonly source: SceneSource,
		private readonly onStatus: (status: ViewerStatus) => void,
		private readonly failure: string,
		private readonly onLoad?: (version: string, load: number) => void
	) {
		void this.load();
	}

	/** Takes each watch snapshot's version. */
	update(version: string | null) {
		this.latest = version;
		this.schedule(true);
	}

	dispose() {
		this.closed.abort();
		clearTimeout(this.timer);
	}

	private schedule(retryFailed: boolean) {
		const stale = this.latest !== this.loadedVersion || (retryFailed && this.state === 'failed');

		if (this.state === 'loading' || !this.latest || !stale) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.load(), RELOAD_DELAY_MS);
	}

	private async load() {
		const { signal } = this.closed;
		this.state = 'loading';
		this.loadedVersion = this.latest;
		this.onStatus({ kind: 'loading' });

		try {
			const { scene, version } = await this.source(signal);

			if (signal.aborted) return;
			this.loadedVersion = version;
			const load = await this.client.load('scene', scene);
			this.state = 'loaded';
			this.onLoad?.(version, load);
		} catch (error) {
			if (signal.aborted) return;
			this.state = 'failed';
			this.onStatus({
				kind: 'error',
				message: error instanceof Error ? error.message : this.failure
			});
		}

		// The source may have changed again while this load ran.
		this.schedule(false);
	}
}
