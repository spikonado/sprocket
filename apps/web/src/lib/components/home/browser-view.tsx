import { ExternalLink, Globe, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BrowserStatus, LocalApi } from '$lib/types/sprocket';

export type BrowserApi = Pick<
	LocalApi,
	'ensureBrowser' | 'watchBrowserStatus' | 'browserDashboardUrl'
>;

type Props = {
	browserApi: BrowserApi | null;
	session?: string | null;
};

export default function BrowserView({ browserApi, session }: Props) {
	const [status, setStatus] = useState<BrowserStatus>({ state: 'installing', error: null });
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (!browserApi) return;

		const api = browserApi;
		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;
		setStatus({ state: 'installing', error: null });

		async function run() {
			let started: BrowserStatus;

			try {
				started = await api.ensureBrowser(signal);
			} catch (error) {
				if (signal.aborted) return;
				setStatus({
					state: 'error',
					error: error instanceof Error ? error.message : 'Couldn’t set up the browser.'
				});

				return;
			}

			if (signal.aborted) return;

			if (started.state === 'error') {
				setStatus(started);

				return;
			}

			await api.watchBrowserStatus({ signal, onEvent: setStatus }).catch(() => undefined);

			if (!signal.aborted) timer = setTimeout(() => void run(), 1000);
		}

		void run();

		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [browserApi, attempt]);

	if (!browserApi) {
		return (
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
				<Globe className="text-muted-foreground size-5" aria-hidden="true" />
				<p role="status" className="text-muted-foreground text-sm">
					Connect to the local Sprocket server to use the browser.
				</p>
			</div>
		);
	}

	const dashboard = new URL(browserApi.browserDashboardUrl);

	if (session) dashboard.searchParams.set('session', session);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{status.state === 'ready' ? (
				<>
					<div className="flex items-center gap-2 border-b px-3 py-1.5">
						<span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />
						<span role="status" className="text-muted-foreground flex-1 text-xs">
							Browser ready
						</span>
						<a
							href={dashboard.href}
							target="_blank"
							rel="noopener noreferrer"
							className="text-muted-foreground hover:text-foreground rounded-md p-1 transition"
							aria-label="Open browser dashboard in a new tab"
							title="Open browser dashboard in a new tab"
						>
							<ExternalLink className="size-3.5" aria-hidden="true" />
						</a>
					</div>
					<iframe
						src={dashboard.href}
						title="Agent browser dashboard"
						className="min-h-0 w-full flex-1 border-0"
						allow="clipboard-read; clipboard-write"
					/>
				</>
			) : (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
					{status.state === 'installing' ? (
						<>
							<LoaderCircle
								className="text-muted-foreground size-5 animate-spin"
								aria-hidden="true"
							/>
							<p role="status" className="text-muted-foreground text-sm">
								Setting up the browser…
							</p>
						</>
					) : (
						<>
							<p role="alert" className="text-destructive text-sm">
								{status.error || 'Couldn’t set up the browser.'}
							</p>
							<button
								type="button"
								className="hover:bg-muted rounded-md border px-3 py-1.5 text-xs transition"
								onClick={() => setAttempt((value) => value + 1)}
							>
								Retry setup
							</button>
						</>
					)}
				</div>
			)}
		</div>
	);
}
