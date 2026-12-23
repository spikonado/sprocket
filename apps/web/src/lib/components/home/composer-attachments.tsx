import { FileText, Play, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatAttachmentSize, type ComposerAttachment } from '$lib/chat/attachments';
import { mediaKindOfType } from '$lib/media/formats';
import { MEDIA_ICONS } from '$lib/media/icons';

function AttachmentPreview({
	file,
	video,
	alt,
	dimmed
}: {
	file: File;
	video: boolean;
	alt: string;
	dimmed: boolean;
}) {
	const [url, setUrl] = useState<string>();

	useEffect(() => {
		const objectUrl = URL.createObjectURL(file);
		setUrl(objectUrl);

		return () => URL.revokeObjectURL(objectUrl);
	}, [file]);

	const className = `size-full object-cover ${dimmed ? 'opacity-50' : ''}`;

	if (video) {
		return (
			<>
				<video
					src={url && `${url}#t=0.001`}
					aria-label={alt}
					muted
					playsInline
					preload="metadata"
					className={`bg-black ${className}`}
				/>
				{dimmed ? null : (
					<Play
						className="pointer-events-none absolute bottom-1.5 left-1.5 size-3.5 fill-white text-white drop-shadow"
						aria-hidden="true"
					/>
				)}
			</>
		);
	}

	return <img src={url} alt={alt} className={className} />;
}

export default function ComposerAttachments({
	attachments,
	disabled,
	onRemove
}: {
	attachments: ComposerAttachment[];
	disabled: boolean;
	onRemove: (localId: string) => void;
}) {
	return (
		<ul
			className="mb-3 flex max-h-36 flex-wrap items-center gap-2 overflow-y-auto"
			aria-label="Attached files"
		>
			{attachments.map((attachment) => {
				const { previewFile } = attachment;
				const previewable = previewFile !== undefined;
				const mediaKind = mediaKindOfType(attachment.mediaType);
				const Icon = mediaKind ? MEDIA_ICONS[mediaKind] : FileText;

				return (
					<li
						key={attachment.localId}
						className={
							previewable
								? `group relative size-14 overflow-hidden rounded-xl border ${
										attachment.status === 'error' ? 'border-rose-500/60' : 'border-border'
									}`
								: `group relative flex h-14 max-w-56 items-center gap-2 overflow-hidden rounded-xl border pr-7 pl-2 ${
										attachment.status === 'error' ? 'border-rose-500/60' : 'border-border'
									}`
						}
						title={
							attachment.error ?? `${attachment.name} · ${formatAttachmentSize(attachment.size)}`
						}
					>
						{previewFile ? (
							<AttachmentPreview
								file={previewFile}
								video={mediaKind === 'video'}
								alt={attachment.name}
								dimmed={attachment.status === 'uploading'}
							/>
						) : (
							<>
								<Icon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
								<span className="min-w-0 text-[12px] leading-4">
									<span className="text-foreground block truncate">{attachment.name}</span>
									<span className="text-muted-foreground block">
										{formatAttachmentSize(attachment.size)}
									</span>
								</span>
							</>
						)}
						{attachment.status === 'uploading' ? (
							<span
								className={`absolute inset-0 flex items-center justify-center ${
									previewable ? '' : 'bg-background/60'
								}`}
								role="status"
								aria-label={`Uploading ${attachment.name}`}
							>
								<span className="border-border border-t-foreground/80 size-3.5 animate-spin rounded-full border-2"></span>
							</span>
						) : attachment.status === 'error' ? (
							<span
								className="bg-destructive/90 text-destructive-foreground absolute inset-x-0 bottom-0 px-1 py-0.5 text-center text-[9px] leading-3"
								role="alert"
							>
								Failed
							</span>
						) : null}
						<button
							type="button"
							className="bg-foreground/70 text-background hover:bg-foreground/90 absolute top-1 right-1 flex size-4.5 cursor-pointer items-center justify-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40"
							aria-label={`Remove ${attachment.name}`}
							disabled={disabled}
							onClick={() => onRemove(attachment.localId)}
						>
							<X className="size-3" aria-hidden="true" />
						</button>
					</li>
				);
			})}
		</ul>
	);
}
