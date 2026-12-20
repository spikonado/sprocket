import { dropExceptionsOutsideApp } from '@sprocket/error-tracking';
import posthog from 'posthog-js';
// Bundled because ad blockers (EasyPrivacy) block the lazily loaded `/posthog-recorder.js` on any host.
import 'posthog-js/dist/posthog-recorder';
import { authState } from '$lib/auth';
import type { RuntimeConfig } from '$lib/runtime-config';

let initialized = false;

export function initAnalytics(config: RuntimeConfig): void {
	const key = config.env.PUBLIC_POSTHOG_KEY?.trim();

	if (!key || initialized) return;
	initialized = true;

	posthog.init(key, {
		api_host: config.env.PUBLIC_POSTHOG_HOST || 'https://kpg.spikonado.com',
		ui_host: 'https://eu.posthog.com',
		defaults: '2026-08-30',
		// The installed app serves its production UI on loopback.
		...(config.machine && import.meta.env.PROD && { internal_or_test_user_hostname: null }),
		capture_exceptions: true,
		before_send: dropExceptionsOutsideApp,
		mask_all_text: true,
		mask_all_element_attributes: true,
		session_recording: { maskAllInputs: true, maskTextSelector: '*' }
	});
	registerSuperProperties(config);

	syncAnalyticsUser(config);
	authState.subscribe(() => syncAnalyticsUser(config));

	if (analyticsClient() === 'desktop') {
		posthog.capture('desktop_app_launched', {
			app_version: config.version ?? null
		});
	}
}

export function analyticsClient(): 'desktop' | 'web' {
	return typeof window !== 'undefined' && window.sprocketDesktopBridge ? 'desktop' : 'web';
}

function registerSuperProperties(config: RuntimeConfig): void {
	posthog.register({
		site: 'sprocket_app',
		client: analyticsClient(),
		app_version: config.version ?? null
	});
}

function syncAnalyticsUser(config: RuntimeConfig): void {
	const { user, isReady, isLoading } = authState.getSnapshot();

	if (!user && (!isReady || isLoading)) return;

	if (
		posthog.get_distinct_id() !== user?.id &&
		posthog.get_property('$user_state') === 'identified'
	) {
		posthog.reset();
		registerSuperProperties(config);
	}

	if (user) {
		posthog.identify(user.id, {
			email: user.email,
			first_name: user.firstName?.trim().split(/\s+/, 1)[0] || null
		});
	}
}

export function captureRenderError(error: Error, componentStack: string | null | undefined): void {
	if (initialized) posthog.captureException(error, { component_stack: componentStack });
}

export function analyticsSessionId(): string | undefined {
	return initialized ? posthog.get_session_id() : undefined;
}

export function captureThreadStart(
	stage: 'attempted' | 'workspace_timeout' | 'workspace_error' | 'launch_error',
	httpStatus?: number
) {
	if (initialized) posthog.capture('thread_start', { stage, http_status: httpStatus });
}

export function captureDesktopUpdate(
	stage: 'available' | 'downloaded' | 'installed' | 'error',
	props: {
		method: 'desktop' | 'package';
		targetVersion?: string | null;
		error?: string | null;
	}
): void {
	if (!initialized) return;

	const base = {
		stage,
		method: props.method,
		target_version: props.targetVersion ?? null
	};

	posthog.capture('desktop_update_event', props.error ? { ...base, error: props.error } : base);
}
