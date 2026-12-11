import { useEffect, useState } from 'react';
import ComposerNotice, { NoticeAction } from './composer-notice';
import ProviderLogo from '$lib/components/provider-logo';
import { CATALOG_UNAVAILABLE_MESSAGE } from '$lib/chat/model-catalog';
import {
	formatRunError,
	parseMessageSegments,
	type FormattedRunError
} from '$lib/chat/provider-errors';

const NOTICE_SLOTS = ['auth', 'error', 'run', 'catalog'] as const;

type NoticeSlot = (typeof NOTICE_SLOTS)[number];

/** Longest unrecognized message shown whole as a notice's title instead of behind a toggle. */
const INLINE_MESSAGE_LIMIT = 90;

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
	const current: Record<NoticeSlot, string | null> = {
		auth: authError?.message ?? null,
		error,
		run: runError,
		catalog: catalogError ? 'catalog' : null
	};

	// A dismissal covers one occurrence: it ends once that notice clears or changes, so the
	// same failure shows again the next time it happens.
	const [dismissed, setDismissed] = useState<Partial<Record<NoticeSlot, string>>>({});

	useEffect(() => {
		setDismissed((previous) => {
			const slots = NOTICE_SLOTS.filter(
				(slot) => previous[slot] !== undefined && previous[slot] !== current[slot]
			);

			if (slots.length === 0) return previous;

			const next = { ...previous };

			for (const slot of slots) delete next[slot];

			return next;
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps -- `current` is rebuilt from these each render.
	}, [current.auth, current.error, current.run, current.catalog]);

	const visible = (slot: NoticeSlot) => current[slot] !== null && dismissed[slot] !== current[slot];

	const dismiss = (slot: NoticeSlot) => () => {
		const value = current[slot];

		if (value !== null) setDismissed((previous) => ({ ...previous, [slot]: value }));
	};

	const formattedError = error && visible('error') ? formatRunError(error) : null;

	const formattedRunError =
		runError && runError !== error && visible('run') ? formatRunError(runError) : null;

	return (
		<>
			{authError && visible('auth') ? (
				<ComposerNotice
					title="Session unavailable"
					action={<RetryButton retrying={authError.retrying} onRetry={authError.onRetry} />}
					onDismiss={dismiss('auth')}
				>
					{authError.message}
				</ComposerNotice>
			) : null}
			{formattedError ? (
				<FormattedErrorNotice
					formatted={formattedError}
					onOpenProviderSettings={onOpenProviderSettings}
					onDismiss={dismiss('error')}
				/>
			) : null}
			{formattedRunError ? (
				<FormattedErrorNotice
					formatted={formattedRunError}
					onOpenProviderSettings={onOpenProviderSettings}
					onDismiss={dismiss('run')}
				/>
			) : null}
			{reconnecting ? (
				<ComposerNotice title="Reconnecting to conversation history" tone="status" />
			) : syncing ? (
				<HistoryLoadingNotice />
			) : null}
			{catalogError && visible('catalog') ? (
				<ComposerNotice
					title="Models unavailable"
					action={<RetryButton retrying={catalogLoading} onRetry={onRetryCatalog} />}
					onDismiss={dismiss('catalog')}
				>
					{CATALOG_UNAVAILABLE_MESSAGE}
				</ComposerNotice>
			) : null}
		</>
	);
}

function FormattedErrorNotice({
	formatted,
	onOpenProviderSettings,
	onDismiss
}: {
	formatted: FormattedRunError;
	onOpenProviderSettings?: () => void;
	onDismiss: () => void;
}) {
	const action =
		formatted.showProviderSettingsAction && onOpenProviderSettings ? (
			<NoticeAction onClick={onOpenProviderSettings}>Settings</NoticeAction>
		) : undefined;

	// An unrecognized short message, such as "Local agent unavailable.", says more than any
	// generic title, so it becomes the title and leaves nothing to expand.
	if (
		formatted.category === 'generic' &&
		formatted.message.length <= INLINE_MESSAGE_LIMIT &&
		!formatted.message.includes('\n')
	) {
		return <ComposerNotice title={formatted.message} action={action} onDismiss={onDismiss} />;
	}

	return (
		<ComposerNotice title={formatted.title} action={action} onDismiss={onDismiss}>
			{formatted.entries ? (
				<ul className="space-y-1.5">
					{formatted.entries.map((entry, index) => (
						<li key={`${entry.label}-${index}`} className="flex items-start gap-2">
							{entry.provider ? (
								<ProviderLogo provider={entry.provider} className="mt-0.5 size-3.5 shrink-0" />
							) : null}
							<span className="min-w-0 flex-1">
								<span className="text-foreground">{entry.label}:</span>{' '}
								<LinkedText text={entry.message} />
							</span>
						</li>
					))}
				</ul>
			) : (
				<LinkedText text={formatted.message} />
			)}
			{formatted.showDocsLink ? (
				<a
					href="https://usesprocket.dev/docs/use/models-and-providers#providers"
					target="_blank"
					rel="noreferrer"
					className="mt-1.5 block w-fit underline underline-offset-2"
				>
					Learn more
				</a>
			) : null}
		</ComposerNotice>
	);
}

function RetryButton({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
	return (
		<NoticeAction disabled={retrying} onClick={onRetry}>
			{retrying ? 'Retrying…' : 'Retry'}
		</NoticeAction>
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
		<ComposerNotice title="Loading history. You can send a prompt meanwhile." tone="status" />
	) : null;
}
