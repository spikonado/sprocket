import { use, useState } from 'react';
import { MarkdownFileLinksContext, fileLinkTarget } from '$lib/chat/markdown-file-links';
import {
	decodeImagePath,
	localFileUrl,
	nextImageRender,
	type MarkdownImageScope
} from '$lib/chat/markdown-images';
import { leafName } from '$lib/chat/side-panel';
import PdfCard, { PdfLink } from '$lib/components/pdf-viewer';

export default function TranscriptPdf({
	path,
	alt,
	imageScope
}: {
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

	// Other sites can refuse to be framed, or serve a page instead of a PDF.
	if (!src.includes('/api/workspace/media?')) return <PdfLink src={src} name={title} />;

	const target = fileLinks ? fileLinkTarget(decodedPath, fileLinks.roots, imageScope) : null;

	return (
		<PdfCard
			src={src}
			name={name}
			title={title}
			defaultOpen
			onOpenFile={fileLinks && target ? () => fileLinks.open(target) : undefined}
		/>
	);
}
