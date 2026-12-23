import { use, useState } from 'react';
import { MarkdownFileLinksContext, fileLinkTarget } from '$lib/chat/markdown-file-links';
import {
	decodeImagePath,
	localFileUrl,
	nextImageRender,
	type MarkdownImageScope
} from '$lib/chat/markdown-images';
import { leafName } from '$lib/chat/side-panel';
import MediaPlayer from '$lib/components/media-player';
import type { MediaKind } from '$lib/media/formats';

export default function TranscriptMedia({
	kind,
	path,
	alt,
	imageScope
}: {
	kind: MediaKind;
	path: string;
	alt: string;
	imageScope?: MarkdownImageScope;
}) {
	const fileLinks = use(MarkdownFileLinksContext);
	const [render] = useState(nextImageRender);
	const decodedPath = decodeImagePath(path);
	const name = leafName(decodedPath);
	const src = localFileUrl('media', path, imageScope, render);

	if (!src) return <p className="text-muted-foreground">{alt || name} (unavailable)</p>;

	const target =
		fileLinks && src.includes('/api/workspace/media?')
			? fileLinkTarget(decodedPath, fileLinks.roots, imageScope)
			: null;

	return (
		<MediaPlayer
			src={src}
			kind={kind}
			name={name}
			title={alt}
			onOpenFile={fileLinks && target ? () => fileLinks.open(target) : undefined}
		/>
	);
}
