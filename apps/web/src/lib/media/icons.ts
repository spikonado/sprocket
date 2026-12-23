import { FileHeadphone, FilePlay, type LucideIcon } from 'lucide-react';
import type { MediaKind } from './formats';

export const MEDIA_ICONS: Record<MediaKind, LucideIcon> = {
	video: FilePlay,
	audio: FileHeadphone
};
