export type OpenSignIn = (url: string) => Promise<void>;

export function reserveSignInBrowser(resuming = false, requirePopup = true) {
	const bridge = window.sprocketDesktopBridge;
	let popup = bridge || resuming ? null : window.open('about:blank', '_blank');
	let lastUrl: string | null = null;

	if (requirePopup && !bridge && !resuming && !popup) {
		throw new Error('Allow popups to install this integration.');
	}

	if (popup) popup.opener = null;

	function detachesOpener() {
		if (lastUrl === null) return false;
		const host = new URL(lastUrl).hostname;

		return host === 'access.stripe.com' || host === 'dashboard.stripe.com';
	}

	return {
		get window() {
			// Stripe's COOP severs the handle, so closed cannot distinguish detachment from cancellation.
			return detachesOpener() ? null : popup;
		},
		async openSignIn(url: string) {
			const detached = popup?.closed && detachesOpener();

			if (popup?.closed && !detached) throw new Error('The sign-in window was closed.');

			if (url === lastUrl) return;
			lastUrl = url;

			if (bridge) await bridge.openExternal(url);
			else if (popup && !detached) {
				popup.location.replace(url);
			} else {
				if (!resuming && !detached) {
					throw new Error('Allow popups to finish installing this integration.');
				}

				// Reloads have no user gesture. The setup card also keeps a link to this page.
				popup = window.open(url, '_blank');

				if (!popup && !resuming) {
					throw new Error('Allow popups to finish installing this integration.');
				}

				if (popup) popup.opener = null;
			}
		},
		close() {
			popup?.close();
		}
	};
}
