import { Download, ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '$lib/utils';

function actionClass(onVideo?: boolean) {
	return cn(
		'pointer-events-auto inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center rounded-md px-1.5 text-xs tabular-nums transition-colors focus-visible:ring-2 focus-visible:outline-none [&_svg]:size-4',
		onVideo
			? 'text-white hover:bg-white/20 focus-visible:ring-white'
			: 'text-muted-foreground hover:text-foreground hover:bg-hover-fill focus-visible:ring-ring'
	);
}

export function IconButton({
	label,
	onVideo,
	onClick,
	children
}: {
	label: string;
	onVideo?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={onClick}
			className={actionClass(onVideo)}
		>
			{children}
		</button>
	);
}

export function isSameOrigin(src: string) {
	return URL.parse(src, window.location.href)?.origin === window.location.origin;
}

export default function FileActions({
	src,
	name,
	onOpenFile,
	onVideo
}: {
	src: string;
	name: string;
	onOpenFile?: () => void;
	onVideo?: boolean;
}) {
	return (
		<>
			{onOpenFile ? (
				<IconButton label="Open in file viewer" onVideo={onVideo} onClick={onOpenFile}>
					<ExternalLink />
				</IconButton>
			) : null}
			<a
				href={src}
				download={name}
				// Browsers ignore `download` for other sites and would leave the app to show the file.
				target={isSameOrigin(src) ? undefined : '_blank'}
				rel="noopener noreferrer"
				aria-label={`Download ${name}`}
				title="Download"
				className={actionClass(onVideo)}
			>
				<Download />
			</a>
		</>
	);
}
