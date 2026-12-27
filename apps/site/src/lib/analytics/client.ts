import { dropExceptionsOutsideApp } from '@sprocket/error-tracking';
import { PUBLIC_POSTHOG_KEY } from 'astro:env/client';
import posthog, { type CaptureResult } from 'posthog-js';
import type { AnalyticsEvents } from '@/lib/analytics/events';
import { allowsAcquisition, isInstallAction, setAcquisitionCookie } from './acquisition';

const POSTHOG_KEY = PUBLIC_POSTHOG_KEY?.trim();
const SITE_PROPERTIES = { site: 'usesprocket' };

/**
 * PostHog autocapture adds `data-ph-capture-attribute-*` values from a clicked element and its
 * ancestors to the click event. Sections inside `<main>` also emit `section_viewed`.
 */
const SECTION_ATTRIBUTE = 'data-ph-capture-attribute-section';

/** Chrome changes `lang` on `<html>`; Edge leaves it and tags translated nodes instead. */
const TRANSLATED_PAGE_SELECTOR = 'html:not([lang="en"]), [_msttexthash]';

let initialized = false;

let sectionObserver: IntersectionObserver | undefined;

const reportedSections = new Set<string>();

function ensurePosthog(): typeof posthog | undefined {
	if (!initialized) {
		initialized = true;

		if (!POSTHOG_KEY) {
			if (import.meta.env.DEV) {
				console.error(
					'PUBLIC_POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once PUBLIC_POSTHOG_KEY is configured'
				);
			}

			return undefined;
		}

		posthog.init(POSTHOG_KEY, {
			api_host: 'https://kpg.spikonado.com',
			ui_host: 'https://eu.posthog.com',
			defaults: '2026-08-30',
			disable_capture_url_hashes: false,
			strict_script_versioning: true,
			capture_exceptions: true,
			before_send: [dropExceptionsOutsideApp, dropTranslatedPageHydrationErrors],
			capture_performance: { web_vitals: true, network_timing: true },
			// Reading the hero's canvas back for replay slows its load and animation.
			session_recording: { captureCanvas: { recordCanvas: false } },
			// Links API route events and errors to the browser's person and session replay.
			tracing_headers: [window.location.hostname]
		});
		posthog.register(SITE_PROPERTIES);
		trackSectionViews();
	}

	return POSTHOG_KEY ? posthog : undefined;
}

/** Browser translators rewrite text before islands hydrate, so React reports a text mismatch. */
function dropTranslatedPageHydrationErrors(event: CaptureResult): CaptureResult | null {
	const hydrationMismatch = event.properties.$exception_list?.some(
		({ value }: { value?: string }) => value?.includes('Minified React error #418')
	);

	return hydrationMismatch && document.querySelector(TRANSLATED_PAGE_SELECTOR) ? null : event;
}

export function initAnalytics(): void {
	ensurePosthog();
}

export function track<E extends keyof AnalyticsEvents>(
	event: E,
	properties: AnalyticsEvents[E],
	source?: Element
): void {
	const section = source?.closest(`[${SECTION_ATTRIBUTE}]`)?.getAttribute(SECTION_ATTRIBUTE);
	const ph = ensurePosthog();
	const props = section ? { ...properties, section } : properties;

	const install = isInstallAction(event, properties);

	const id =
		install &&
		ph?.get_property('$user_state') === 'anonymous' &&
		!ph.has_opted_out_capturing() &&
		allowsAcquisition()
			? crypto.randomUUID?.()
			: undefined;

	const captured = ph?.capture(event, id ? { ...props, acquisition_id: id } : props);

	// A skipped install action must also replace any earlier attribution.
	if (install) setAcquisitionCookie(captured ? id : undefined);
}

export function captureException(cause: unknown, context: string): void {
	ensurePosthog()?.captureException(cause, { context });
}

export function observeSection(section: Element): () => void {
	ensurePosthog();
	sectionObserver?.observe(section);

	return () => sectionObserver?.unobserve(section);
}

export function setAnalyticsUser(user: { id: string; email: string } | null): void {
	const ph = ensurePosthog();

	if (!ph) return;

	if (ph.get_property('$user_state') === 'identified' && ph.get_distinct_id() !== user?.id) {
		ph.reset();
		ph.register(SITE_PROPERTIES);
	}

	if (user) ph.identify(user.id, { email: user.email });
}

function trackSectionViews(): void {
	if (typeof IntersectionObserver === 'undefined') return;

	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				const section = entry.target.getAttribute(SECTION_ATTRIBUTE);

				if (!entry.isIntersecting || !section) continue;
				observer.unobserve(entry.target);

				if (reportedSections.has(section)) continue;
				reportedSections.add(section);
				posthog.capture('section_viewed', { section } satisfies AnalyticsEvents['section_viewed']);
			}
		},
		{ threshold: 0.35, rootMargin: '0px 0px -10% 0px' }
	);

	sectionObserver = observer;
	document.querySelectorAll(`main [${SECTION_ATTRIBUTE}]`).forEach((el) => observer.observe(el));
}
