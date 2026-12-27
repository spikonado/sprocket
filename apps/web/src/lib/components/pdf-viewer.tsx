import { ArrowUpRight, ChevronRight, FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import FileActions from '$lib/components/file-actions';
import { cn } from '$lib/utils';

/** Phones and tablets frame only the first page of a PDF, or nothing, but can open one in its own tab. */
function canFramePdf() {
	return navigator.pdfViewerEnabled && !window.matchMedia('(pointer: coarse)').matches;
}

type FileProps = { src: string; name: string };

export function PdfLink({ src, name, className }: FileProps & { className?: string }) {
	return (
		<a
			href={src}
			target="_blank"
			rel="noopener noreferrer"
			aria-label={`Open ${name}`}
			className={cn(
				'border-hairline bg-surface hover:bg-hover-fill text-foreground focus-visible:ring-ring my-3 flex w-full max-w-lg items-center gap-3 rounded-xl border px-3 py-2.5 text-sm no-underline transition-colors focus-visible:ring-2 focus-visible:outline-none',
				className
			)}
		>
			<FileText className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1 truncate font-medium">{name}</span>
			<ArrowUpRight className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
		</a>
	);
}

function PdfFrame({ src, name, inline }: FileProps & { inline?: boolean }) {
	const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

	// A frame reports no load errors and would show the server's error response as the document.
	useEffect(() => {
		const controller = new AbortController();

		fetch(src, { method: 'HEAD', signal: controller.signal }).then(
			(response) => setStatus(response.ok ? 'ready' : 'error'),
			() => {
				if (!controller.signal.aborted) setStatus('error');
			}
		);

		return () => controller.abort();
	}, [src]);

	const heightClass = inline ? 'h-[min(36rem,70dvh)]' : 'h-full';

	if (status === 'ready') {
		return (
			<iframe
				// Chrome's page thumbnails would take half of an inline viewer.
				src={inline ? `${src}#navpanes=0` : src}
				title={name}
				className={cn('block w-full border-0', heightClass)}
			/>
		);
	}

	return (
		<p
			role={status === 'error' ? 'alert' : 'status'}
			className={cn(
				'text-muted-foreground flex items-center justify-center p-4 text-center text-sm',
				inline && status === 'error' ? undefined : heightClass
			)}
		>
			{status === 'error' ? `Can’t open ${name}. The file may be missing.` : `Loading ${name}…`}
		</p>
	);
}

export function PdfFile({ src, name }: FileProps) {
	return canFramePdf() ? (
		<div className="min-h-0 flex-1">
			<PdfFrame key={src} src={src} name={name} />
		</div>
	) : (
		<div className="flex min-h-0 flex-1 items-center justify-center p-4">
			<PdfLink src={src} name={name} />
		</div>
	);
}

export default function PdfCard({
	src,
	name,
	title = name,
	defaultOpen = false,
	className,
	onOpenFile
}: FileProps & {
	title?: string;
	defaultOpen?: boolean;
	className?: string;
	onOpenFile?: () => void;
}) {
	const [open, setOpen] = useState(defaultOpen);

	if (!canFramePdf()) return <PdfLink src={src} name={title} className={className} />;

	return (
		<figure
			role="group"
			aria-label={`PDF: ${title}`}
			className={cn(
				'border-hairline bg-surface text-foreground my-3 w-full overflow-hidden rounded-xl border',
				!open && 'max-w-lg',
				className
			)}
		>
			<div className="flex items-center gap-0.5 p-1.5">
				<button
					type="button"
					aria-expanded={open}
					title={title}
					onClick={() => setOpen(!open)}
					className="hover:bg-hover-fill focus-visible:ring-ring flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none"
				>
					<ChevronRight
						className={cn(
							'text-muted-foreground size-4 shrink-0 transition-transform motion-reduce:transition-none',
							open && 'rotate-90'
						)}
						aria-hidden="true"
					/>
					<FileText className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
					<span className="truncate">{title}</span>
				</button>
				<FileActions src={src} name={name} onOpenFile={onOpenFile} />
			</div>
			{open ? (
				<div className="border-hairline border-t">
					<PdfFrame key={src} src={src} name={name} inline />
				</div>
			) : null}
		</figure>
	);
}
