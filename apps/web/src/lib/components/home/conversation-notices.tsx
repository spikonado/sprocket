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

const NOTICE_SLOTS = ['auth', 'error', 'run', 'catalog'] as const;

type NoticeSlot = (typeof NOTICE_SLOTS)[number];

const ACTION_CLASS = 'h-8 shrink-0 px-4 text-xs';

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
					action={<RetryButton retrying={authError.retrying} onRetry={authError.onRetry} />}
					onDismiss={dismiss('auth')}
				>
					{authError.message}
				</ComposerNotice>
			) : null}
			{formattedError ? (
				<RunErrorNotice
					formatted={formattedError}
					onOpenProviderSettings={onOpenProviderSettings}
					onDismiss={dismiss('error')}
				/>
			) : null}
			{formattedRunError ? (
				<RunErrorNotice
					formatted={formattedRunError}
					onOpenProviderSettings={onOpenProviderSettings}
					onDismiss={dismiss('run')}
				/>
			) : null}
			{reconnecting ? (
				<ComposerNotice tone="status">Reconnecting to conversation history…</ComposerNotice>
			) : syncing ? (
				<HistoryLoadingNotice />
			) : null}
			{catalogError && visible('catalog') ? (
				<ComposerNotice
					action={<RetryButton retrying={catalogLoading} onRetry={onRetryCatalog} />}
					onDismiss={dismiss('catalog')}
				>
					{CATALOG_UNAVAILABLE_MESSAGE}
				</ComposerNotice>
			) : null}
		</>
	);
}

function RunErrorNotice({
	formatted,
	onOpenProviderSettings,
	onDismiss
}: {
	formatted: FormattedRunError;
	onOpenProviderSettings?: () => void;
	onDismiss: () => void;
}) {
	const action =
		formatted.action === 'provider_settings' && onOpenProviderSettings ? (
			<Button variant="outline" className={ACTION_CLASS} onclick={onOpenProviderSettings}>
				Open settings
			</Button>
		) : formatted.action === 'troubleshooting' ? (
			<Button
				variant="outline"
				className={ACTION_CLASS}
				href="https://usesprocket.dev/docs/troubleshooting#machine-connection-errors"
				newTab
			>
				Troubleshoot
			</Button>
		) : undefined;

	return (
		<ComposerNotice action={action} onDismiss={onDismiss}>
			<LinkedText text={formatted.message} />
			{formatted.entries ? (
				<ul className="text-muted-foreground mt-1 space-y-1">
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
			) : null}
		</ComposerNotice>
	);
}

function RetryButton({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
	return (
		<Button variant="outline" className={ACTION_CLASS} disabled={retrying} onclick={onRetry}>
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
		<ComposerNotice tone="status">Loading history. You can send a prompt meanwhile.</ComposerNotice>
	) : null;
}
