import { Globe } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { LocalApi, TranscriptScopeRequest } from '$lib/types/sprocket';

export type ActiveBrowserSessionProps = {
	api: Pick<LocalApi, 'watchBrowserSession'>;
	scope: TranscriptScopeRequest;
	browserVisible: boolean;
	onOpenBrowser: () => void;
};

function ScopedActiveBrowserSession({
	api,
	scope: { userId, threadId },
	browserVisible,
	onOpenBrowser
}: ActiveBrowserSessionProps) {
	const [active, setActive] = useState(false);

	useEffect(() => {
		const controller = new AbortController();

		void api.watchBrowserSession(
			{ userId, threadId },
			{
				signal: controller.signal,
				onEvent: (status) => {
					if (!controller.signal.aborted) setActive(status.active);
				},
				onError: () => {}
			}
		);

		return () => controller.abort();
	}, [api, userId, threadId]);

	if (!active || browserVisible) return null;

	return (
		<section
			aria-label="Active browser session"
			className="mx-auto mb-3 w-full max-w-[48rem] shrink-0 px-4"
		>
			<div className="border-hairline bg-surface flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs">
				<span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
				<Globe className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
				<span className="text-muted-foreground min-w-0 flex-1 truncate">Agent browser is open</span>
				<button
					type="button"
					onClick={onOpenBrowser}
					className="border-hairline bg-background text-foreground hover:bg-hover-fill focus-visible:ring-ring shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium transition focus-visible:ring-2 focus-visible:outline-none"
				>
					Open browser
				</button>
			</div>
		</section>
	);
}

export default function ActiveBrowserSession(props: ActiveBrowserSessionProps) {
	return (
		<ScopedActiveBrowserSession key={`${props.scope.userId}:${props.scope.threadId}`} {...props} />
	);
}
