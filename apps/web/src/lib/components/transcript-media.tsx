import { use, useState } from 'react';
import { MarkdownFileLinksContext, fileLinkTarget } from '$lib/chat/markdown-file-links';
import {
	decodeImagePath,
	isRemoteSource,
	localFileUrl,
	nextImageRender,
	type MarkdownImageScope
} from '$lib/chat/markdown-images';
import { leafName } from '$lib/chat/side-panel';
import MediaPlayer from '$lib/components/media-player';
import PdfCard, { PdfLink } from '$lib/components/pdf-viewer';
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
	const title = alt.trim() || name;
	const src = localFileUrl('media', path, imageScope, render);

	if (!src) return <p className="text-muted-foreground">{title} (unavailable)</p>;

	const remote = isRemoteSource(path);

	const target =
		fileLinks && !remote ? fileLinkTarget(decodedPath, fileLinks.roots, imageScope) : null;

	const onOpenFile = fileLinks && target ? () => fileLinks.open(target) : undefined;

	if (kind === 'pdf') {
		// Remote URLs can serve HTML instead of a PDF.
		if (remote) return <PdfLink src={src} name={title} />;

		return <PdfCard src={src} name={name} title={title} defaultOpen onOpenFile={onOpenFile} />;
	}

	return <MediaPlayer src={src} kind={kind} name={name} title={title} onOpenFile={onOpenFile} />;
}
