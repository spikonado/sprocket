import { useEffect, useState } from 'react';
import ComposerNotice from './composer-notice';
import Button from '$lib/components/ui/button/button';
import { CATALOG_UNAVAILABLE_MESSAGE } from '$lib/chat/model-catalog';

type Props = {
	error: string | null;
	authError?: {
		message: string;
		retrying: boolean;
		onRetry: () => void;
	} | null;
	runError: string | null;
	reconnecting: boolean;
	syncing: boolean;
	catalogError: boolean;
	catalogLoading: boolean;
	onRetryCatalog: () => void;
};

export default function ConversationNotices({
	error,
	authError = null,
	runError,
	reconnecting,
	syncing,
	catalogError,
	catalogLoading,
	onRetryCatalog
}: Props) {
	return (
		<>
			{authError ? (
				<ComposerNotice
					title="Session unavailable"
					tone="error"
					action={<RetryButton retrying={authError.retrying} onRetry={authError.onRetry} />}
				>
					{authError.message}
				</ComposerNotice>
			) : null}
			{error ? (
				<ComposerNotice title="Something went wrong" tone="error">
					<ErrorMessage message={error} />
				</ComposerNotice>
			) : null}
			{runError && runError !== error ? (
				<ComposerNotice title="Run couldn't continue">
					<ErrorMessage message={runError} />
				</ComposerNotice>
			) : null}
			{reconnecting ? (
				<ComposerNotice title="Reconnecting" tone="status">
					Reconnecting to conversation history.
				</ComposerNotice>
			) : syncing ? (
				<HistoryLoadingNotice />
			) : null}
			{catalogError ? (
				<ComposerNotice
					title="Models unavailable"
					tone="error"
					action={<RetryButton retrying={catalogLoading} onRetry={onRetryCatalog} />}
				>
					{CATALOG_UNAVAILABLE_MESSAGE}
				</ComposerNotice>
			) : null}
		</>
	);
}

function RetryButton({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
	return (
		<Button variant="outline" className="h-8 px-3" disabled={retrying} onclick={onRetry}>
			{retrying ? 'Retrying…' : 'Retry'}
		</Button>
	);
}

function ErrorMessage({ message }: { message: string }) {
	return (
		<>
			{message}
			{/usage limit|rate limit|at capacity/i.test(message) ? (
				<>
					{' '}
					<a
						href="https://usesprocket.dev/docs/use/models-and-providers#providers"
						target="_blank"
						rel="noreferrer"
						className="underline underline-offset-2"
					>
						Learn more
					</a>
				</>
			) : null}
		</>
	);
}

function HistoryLoadingNotice() {
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		const timeout = setTimeout(() => setVisible(true), 2_000);

		return () => clearTimeout(timeout);
	}, []);

	return visible ? (
		<ComposerNotice title="Loading history" tone="status">
			Conversation history is still loading. You can send a prompt while it loads.
		</ComposerNotice>
	) : null;
}
