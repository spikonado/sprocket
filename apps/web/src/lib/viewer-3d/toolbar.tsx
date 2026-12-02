import type { ReactNode } from 'react';

export const VIEWER_PANEL =
	'bg-background/90 border-hairline rounded-lg border text-xs shadow-sm backdrop-blur';

export const VIEWER_ICON_BUTTON =
	'focus-visible:ring-ring text-muted-foreground hover:text-foreground flex size-6 items-center justify-center rounded-full transition focus-visible:ring-2 focus-visible:outline-none';

export function ViewerToolbar({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div
			role="toolbar"
			aria-label={label}
			className="bg-muted/90 border-hairline/60 flex items-center gap-0.5 rounded-full border p-0.5 shadow-sm backdrop-blur"
		>
			{children}
		</div>
	);
}

export function ViewerToolButton({
	label,
	title = label,
	pressed,
	onClick,
	children
}: {
	label: string;
	title?: string;
	pressed?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-pressed={pressed}
			title={title}
			onClick={onClick}
			className={`${VIEWER_ICON_BUTTON} ${pressed ? 'bg-background text-foreground shadow-sm' : ''}`}
		>
			{children}
			<span className="sr-only">{label}</span>
		</button>
	);
}
