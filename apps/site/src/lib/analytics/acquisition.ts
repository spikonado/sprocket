import { SPROCKET_INSTALL_COMMAND, SPROCKET_POWERSHELL_COMMAND } from '@/lib/sprocket-releases';
import type { AnalyticsEvents } from './events';

export const acquisitionCookie = '__Host-sprocket-acquisition';

export function allowsAcquisition() {
	return (
		navigator.doNotTrack !== '1' &&
		!('globalPrivacyControl' in navigator && navigator.globalPrivacyControl)
	);
}

export function isInstallAction(
	event: keyof AnalyticsEvents,
	properties: AnalyticsEvents[keyof AnalyticsEvents]
) {
	if (event === 'sprocket_download_clicked') return true;

	return (
		event === 'install_command_copied' &&
		'command' in properties &&
		(properties.command === SPROCKET_INSTALL_COMMAND ||
			properties.command === SPROCKET_POWERSHELL_COMMAND)
	);
}

export function rememberAcquisition(id?: string) {
	try {
		document.cookie = `${acquisitionCookie}=${id ?? ''}; Max-Age=${id ? 1800 : 0}; Path=/; Secure; SameSite=Strict`;
	} catch {
		// A blocked cookie must not interrupt a download or clipboard write.
	}
}
