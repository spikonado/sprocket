import { FileHeadphone, FilePlay, FileText, type LucideIcon } from 'lucide-react';
import type { MediaKind } from './formats';

export const MEDIA_ICONS: Record<MediaKind, LucideIcon> = {
	video: FilePlay,
	audio: FileHeadphone,
	pdf: FileText
};
