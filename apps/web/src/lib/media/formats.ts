export type MediaKind = 'video' | 'audio';

const VIDEO_FILE = /\.(?:mp4|m4v|mov|webm|mkv|ogv)$/i;
const AUDIO_FILE = /\.(?:mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/i;

export const PDF_FILE = /\.pdf$/i;

export function isPdfType(mediaType: string) {
	return mediaType.toLowerCase() === 'application/pdf';
}

export function detectMediaKind(path: string): MediaKind | null {
	if (VIDEO_FILE.test(path)) return 'video';

	return AUDIO_FILE.test(path) ? 'audio' : null;
}

export function mediaKindOfType(mediaType: string): MediaKind | null {
	const type = mediaType.toLowerCase();

	// Browsers report TypeScript files as MPEG transport streams, which they can't play anyway.
	if (type === 'video/mp2t') return null;

	if (type.startsWith('video/')) return 'video';

	return type.startsWith('audio/') ? 'audio' : null;
}
