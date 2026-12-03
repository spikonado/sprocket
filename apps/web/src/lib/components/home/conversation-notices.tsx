import { useEffect, useState } from 'react';
import ComposerNotice from './composer-notice';
import Button from '$lib/components/ui/button/button';
import ProviderLogo from '$lib/components/provider-logo';
import { CATALOG_UNAVAILABLE_MESSAGE } from '$lib/chat/model-catalog';
import {
	formatRunError,
	parseMessageSegments,
	type FormattedRunError
} from '$lib/chat/provider-errors';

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
	onOpenProviderSettings?: () => void;
};

export default function ConversationNotices({
	error,
	authError = null,
	runError,
	reconnecting,
	syncing,
	catalogError,
	catalogLoading,
	onRetryCatalog,
	onOpenProviderSettings
}: Props) {
	const formattedError = error ? formatRunError(error) : null;
	const formattedRunError = runError && runError !== error ? formatRunError(runError) : null;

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
			{formattedError ? (
				<FormattedErrorNotice
					formatted={
						formattedError.category === 'generic'
							? { ...formattedError, title: 'Something went wrong', tone: 'error' }
							: formattedError
					}
					onOpenProviderSettings={onOpenProviderSettings}
				/>
			) : null}
			{formattedRunError ? (
				<FormattedErrorNotice
					formatted={formattedRunError}
					onOpenProviderSettings={onOpenProviderSettings}
				/>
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

function FormattedErrorNotice({
	formatted,
	onOpenProviderSettings
}: {
	formatted: FormattedRunError;
	onOpenProviderSettings?: () => void;
}) {
	const action =
		formatted.showProviderSettingsAction && onOpenProviderSettings ? (
			<Button variant="outline" className="h-8 px-3" onclick={onOpenProviderSettings}>
				Open provider settings
			</Button>
		) : undefined;

	return (
		<ComposerNotice title={formatted.title} tone={formatted.tone} action={action}>
			{formatted.entries ? (
				<ul className="mt-1 space-y-1.5">
					{formatted.entries.map((entry, index) => (
						<li key={`${entry.label}-${index}`} className="flex items-start gap-2">
							{entry.provider ? (
								<ProviderLogo provider={entry.provider} className="mt-0.5 size-3.5 shrink-0" />
							) : null}
							<span className="min-w-0 flex-1">
								<span className="font-medium">{entry.label}:</span>{' '}
								<LinkedText text={entry.message} />
							</span>
						</li>
					))}
				</ul>
			) : (
				<LinkedText text={formatted.message} />
			)}
			{formatted.showDocsLink ? (
				<>
					{formatted.entries ? null : ' '}
					<a
						href="https://usesprocket.dev/docs/use/models-and-providers#providers"
						target="_blank"
						rel="noreferrer"
						className={
							formatted.entries
								? 'mt-1.5 inline-block underline underline-offset-2'
								: 'underline underline-offset-2'
						}
					>
						Learn more
					</a>
				</>
			) : null}
		</ComposerNotice>
	);
}

function RetryButton({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
	return (
		<Button variant="outline" className="h-8 px-3" disabled={retrying} onclick={onRetry}>
			{retrying ? 'Retrying…' : 'Retry'}
		</Button>
	);
}

function LinkedText({ text }: { text: string }) {
	const segments = parseMessageSegments(text);

	return (
		<>
			{segments.map((segment, index) =>
				segment.type === 'link' ? (
					<a
						key={`${segment.href}-${index}`}
						href={segment.href}
						target="_blank"
						rel="noreferrer"
						className="underline underline-offset-2"
					>
						{segment.label}
					</a>
				) : (
					<span key={index}>{segment.value}</span>
				)
			)}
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
