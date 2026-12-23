import { CircleAlert, HardDrive, LoaderCircle, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '$lib/utils';

export const COMPOSER_ACTION_CLASS = 'h-8 shrink-0 px-4 text-xs';

type Props = {
	children: ReactNode;
	tone?: 'error' | 'status' | 'localCopy';
	action?: ReactNode;
	onDismiss?: () => void;
};

/** A notice above the composer: the message, then what the user can do about it. */
export default function ComposerNotice({ children, tone = 'error', action, onDismiss }: Props) {
	const Icon = { error: CircleAlert, status: LoaderCircle, localCopy: HardDrive }[tone];

	return (
		<div
			className="border-border bg-surface/80 flex items-center gap-3 rounded-xl border px-3.5 py-2.5"
			role={tone === 'error' ? 'alert' : 'status'}
		>
			<Icon
				className={cn(
					'size-4 shrink-0',
					tone === 'error' ? 'text-rose-500' : 'text-muted-foreground',
					tone === 'status' && 'animate-spin'
				)}
				aria-hidden="true"
			/>
			<div className="text-foreground min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]">
				{children}
			</div>
			{action}
			{onDismiss ? (
				<button
					type="button"
					className="text-muted-foreground hover:text-foreground hover:bg-hover-fill -mr-1.5 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition"
					aria-label="Dismiss"
					onClick={onDismiss}
				>
					<X className="size-3.5" aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}
