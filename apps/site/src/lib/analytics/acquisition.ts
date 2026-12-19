import { SPROCKET_INSTALL_COMMAND, SPROCKET_POWERSHELL_COMMAND } from '@/lib/sprocket-releases';
import type { AnalyticsEvents } from './events';

export const ACQUISITION_COOKIE = '__Host-sprocket-acquisition';

export function allowsAcquisition() {
	return (
		navigator.doNotTrack !== '1' &&
		!('globalPrivacyControl' in navigator && navigator.globalPrivacyControl)
	);
}

// Check for an opt-out since the click without starting PostHog on the return page.
export function hasPendingAcquisition(projectKey: string) {
	try {
		const cookies = document.cookie.split('; ');
		const consentKey = `__ph_opt_in_out_${projectKey}`;

		return (
			cookies.some((cookie) => cookie.startsWith(`${ACQUISITION_COOKIE}=`)) &&
			!cookies.includes(`${consentKey}=0`) &&
			localStorage.getItem(consentKey) !== '0' &&
			allowsAcquisition()
		);
	} catch {
		return false;
	}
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

export function setAcquisitionCookie(id?: string) {
	try {
		document.cookie = `${ACQUISITION_COOKIE}=${id ?? ''}; Max-Age=${id ? 30 * 60 : 0}; Path=/; Secure; SameSite=Strict`;
	} catch {
		// A blocked cookie must not interrupt a download or clipboard write.
	}
}
