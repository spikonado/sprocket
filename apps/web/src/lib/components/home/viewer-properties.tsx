import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { VIEWER_ICON_BUTTON, VIEWER_PANEL } from '$lib/viewer-3d/toolbar';

/** The picked item's panel in the KiCad viewers. `className` places it. */
export function PropertiesPanel({
	kind,
	title,
	onClose,
	className,
	children
}: {
	kind: string;
	title: string | null | undefined;
	onClose: () => void;
	className: string;
	children: ReactNode;
}) {
	return (
		<section
			aria-label="Selected item"
			className={`${VIEWER_PANEL} z-10 w-60 max-w-[calc(100%-1.5rem)] p-2 ${className}`}
		>
			<header className="mb-1 flex items-center gap-2">
				<span className="text-muted-foreground shrink-0">{kind}</span>
				{title && <span className="truncate font-mono">{title}</span>}
				<button type="button" onClick={onClose} className={`${VIEWER_ICON_BUTTON} ml-auto size-5`}>
					<X className="size-3.5" aria-hidden="true" />
					<span className="sr-only">Clear selection</span>
				</button>
			</header>
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">{children}</dl>
		</section>
	);
}

export function PropertyRow({ label, value }: { label: string; value: string | null | undefined }) {
	if (!value) return null;

	return (
		<>
			<dt className="text-muted-foreground">{label}</dt>
			<dd className="truncate font-mono" title={value}>
				{value}
			</dd>
		</>
	);
}
