import { FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isPreviewableImageMediaType } from '$lib/chat/attachments';
import type { ViewerImage } from '$lib/components/image-viewer';
import MediaPlayer from '$lib/components/media-player';
import { mediaKindOfType } from '$lib/media/formats';
import type { MessageAttachment } from '$lib/types/sprocket';

const MAX_PRELOAD_BYTES = 32 * 1024 * 1024;

type Props = {
	attachment: MessageAttachment;
	url: string | null | undefined;
	onOpen: (image: ViewerImage) => void;
};

export default function TranscriptAttachment({ attachment, url, onOpen }: Props) {
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	const { fileId, name, mediaType, size } = attachment;
	const mediaKind = mediaKindOfType(mediaType);

	// Reopening the tab or thread retries a failed image.
	useEffect(() => () => setFailedUrl(null), []);

	if (!fileId || !url || failedUrl === url) {
		return (
			<span className="text-muted-foreground border-hairline bg-hover-fill inline-flex items-center rounded-xl border px-3 py-2 text-xs">
				{`${name} (${fileId ? 'unavailable' : 'deleted'})`}
			</span>
		);
	}

	if (mediaKind) {
		return (
			<MediaPlayer
				src={url}
				kind={mediaKind}
				name={name}
				// The local server downloads the whole attachment before it answers the first request.
				preload={size > MAX_PRELOAD_BYTES ? 'none' : 'metadata'}
				className="my-0"
			/>
		);
	}

	if (isPreviewableImageMediaType(mediaType)) {
		return (
			<button
				type="button"
				className="border-border bg-hover-fill hover:border-border focus-visible:ring-ring/40 block size-14 cursor-zoom-in overflow-hidden rounded-xl border transition focus-visible:ring-2 focus-visible:outline-none"
				aria-label={`View ${name}`}
				title={name}
				onClick={() => onOpen({ url, name, mediaType })}
			>
				<img
					src={url}
					alt=""
					loading="lazy"
					className="size-full object-cover"
					onError={() => setFailedUrl(url)}
				/>
			</button>
		);
	}

	return (
		<a
			href={url}
			download={name}
			className="border-border hover:border-border focus-visible:ring-ring/40 text-foreground inline-flex h-14 max-w-56 items-center gap-2 rounded-xl border px-3 py-2 text-xs transition focus-visible:ring-2 focus-visible:outline-none"
			aria-label={`Download ${name}`}
			title={name}
		>
			<FileText className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 truncate">{name}</span>
		</a>
	);
}
