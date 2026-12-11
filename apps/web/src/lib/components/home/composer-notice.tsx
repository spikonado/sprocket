import { ChevronDown, CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

type Props = {
	title: string;
	/** Shown only when the notice is expanded. */
	children?: ReactNode;
	tone?: 'error' | 'status';
	/** A compact control kept on the notice's single line, such as Retry. */
	action?: ReactNode;
	onDismiss?: () => void;
};

/** A one-line notice above the composer whose details expand on demand. */
export default function ComposerNotice({
	title,
	children,
	tone = 'error',
	action,
	onDismiss
}: Props) {
	const [expanded, setExpanded] = useState(false);
	const detailsId = useId();
	const Icon = tone === 'status' ? LoaderCircle : CircleAlert;

	return (
		<div
			className="bg-surface/80 rounded-xl border border-[var(--hairline)] text-[13px] leading-5"
			role={tone === 'status' ? 'status' : 'alert'}
		>
			<div className="flex min-h-9 items-center gap-2 py-1 pr-1 pl-3">
				<Icon
					className={`size-3.5 shrink-0 ${
						tone === 'status' ? 'text-muted-foreground animate-spin' : 'text-rose-500'
					}`}
					aria-hidden="true"
				/>
				{children ? (
					<button
						type="button"
						className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
						aria-expanded={expanded}
						aria-controls={detailsId}
						onClick={() => setExpanded((open) => !open)}
					>
						<span className="truncate">{title}</span>
						<ChevronDown
							className={`text-muted-foreground size-3.5 shrink-0 transition-transform ${
								expanded ? 'rotate-180' : ''
							}`}
							aria-hidden="true"
						/>
					</button>
				) : (
					// With nothing to expand, the title is the whole message, so it wraps instead of clipping.
					<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
				)}
				{action}
				{onDismiss ? (
					<button
						type="button"
						className="text-muted-foreground hover:text-foreground hover:bg-hover-fill flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition sm:size-7"
						aria-label={`Dismiss ${title}`}
						onClick={onDismiss}
					>
						<X className="size-3.5" aria-hidden="true" />
					</button>
				) : null}
			</div>
			{children && expanded ? (
				<div
					id={detailsId}
					className="text-muted-foreground border-t border-[var(--hairline)] px-3 py-2 text-[12.5px] [overflow-wrap:anywhere] whitespace-pre-line"
				>
					{children}
				</div>
			) : null}
		</div>
	);
}

/** A small button that fits on a notice's single line. */
export function NoticeAction({
	children,
	disabled = false,
	onClick
}: {
	children: ReactNode;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			className="border-border hover:bg-hover-fill shrink-0 cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition disabled:pointer-events-none disabled:opacity-50"
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</button>
	);
}
