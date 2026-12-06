import { z } from 'zod';
import type { CompletionProvider } from '@convex/lib/validators';
import { completionProviderLabels } from './providers';

export type RunErrorCategory =
	| 'authentication'
	| 'billing'
	| 'rate_limit'
	| 'permission'
	| 'model_unavailable'
	| 'context_length'
	| 'content_policy'
	| 'unavailable'
	| 'all_providers_failed'
	| 'generic';

export type ProviderFailureEntry = {
	provider: CompletionProvider | null;
	label: string;
	message: string;
};

export type FormattedRunError = {
	category: RunErrorCategory;
	title: string;
	tone: 'error' | 'warning';
	message: string;
	entries?: ProviderFailureEntry[];
	showProviderSettingsAction: boolean;
	showDocsLink: boolean;
};

export type MessageSegment =
	{ type: 'text'; value: string } | { type: 'link'; href: string; label: string };

type UnwrappedProviderError = {
	message: string;
	status?: number;
	code?: string;
};

type ExtractedJsonError = {
	message: string;
	code?: string;
};

const completionProviders: readonly CompletionProvider[] = [
	'spikonado',
	'openai',
	'chatgpt',
	'grok',
	'claude',
	'anthropic',
	'vercel',
	'openrouter',
	'opencode',
	'opencode-go',
	'muse',
	'morph',
	'google',
	'xai',
	'vertex'
];

const labelToProvider = new Map<string, CompletionProvider>(
	completionProviders.map((provider) => [
		completionProviderLabels[provider].toLowerCase(),
		provider
	])
);

const RAW_PROVIDER_PREFIX = /^(?:Provider response error:\s*)?(?:status\s+(\d{3})[^:]*:\s*)/i;
const TRAILING_DIAGNOSTIC_SUFFIX = /\s+\(request id:\s*[^)]+\)(?:\s+\[[^\]]+\])?$/i;

const SECRET_KEY_PATTERN =
	/\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-(?:proj-|svcacct-|admin-|or-)?[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|vck_[A-Za-z0-9_-]{16,}|oc_sk_[A-Za-z0-9_-]{16,})\b/g;

const innerErrorSchema = z
	.object({
		message: z.string().optional(),
		code: z.union([z.string(), z.number().transform((value) => String(value))]).optional(),
		status: z.string().optional(),
		type: z.string().optional()
	})
	.passthrough();

const normalizedErrorField = z.union([
	innerErrorSchema,
	z.string().transform((message) => ({
		message,
		code: undefined,
		status: undefined,
		type: undefined
	}))
]);

const errorDocSchema = z
	.object({
		error: normalizedErrorField.optional(),
		message: z.string().optional(),
		detail: z.string().optional(),
		error_type: z.string().optional(),
		response: z
			.object({
				error: innerErrorSchema.optional(),
				error_type: z.string().optional()
			})
			.passthrough()
			.optional()
	})
	.passthrough();

const errorPayloadSchema = z.union([errorDocSchema, z.array(errorDocSchema)]);

function redactKeys(text: string): string {
	return text.replace(SECRET_KEY_PATTERN, '[redacted]');
}

function extractJsonErrorMessage(raw: string): ExtractedJsonError | null {
	const trimmed = raw.trim();

	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;

	try {
		const parsed = errorPayloadSchema.safeParse(JSON.parse(trimmed));

		if (!parsed.success) return null;

		const doc = Array.isArray(parsed.data) ? parsed.data[0] : parsed.data;

		if (!doc) return null;

		const nestedError = doc.response?.error ?? doc.error;
		const messageCandidate = nestedError?.message ?? doc.message ?? doc.detail ?? null;

		const codeCandidate =
			doc.response?.error_type ??
			doc.error_type ??
			nestedError?.code ??
			nestedError?.status ??
			nestedError?.type;

		if (!messageCandidate || messageCandidate.trim() === '{}' || !messageCandidate.trim()) {
			return codeCandidate ? { message: '', code: codeCandidate } : null;
		}

		return { message: redactKeys(messageCandidate.trim()), code: codeCandidate };
	} catch {
		return null;
	}
}

function unwrapRawProviderError(raw: string): UnwrappedProviderError {
	let text = raw.trim().replace(TRAILING_DIAGNOSTIC_SUFFIX, '');
	let status: number | undefined;

	const prefixMatch = RAW_PROVIDER_PREFIX.exec(text);

	if (prefixMatch) {
		status = Number(prefixMatch[1]);
		text = text.slice(prefixMatch[0].length).trim();
	}

	const jsonResult = extractJsonErrorMessage(text);

	if (jsonResult) {
		return {
			message: jsonResult.message || fallbackMessageForStatus(status),
			status,
			code: jsonResult.code
		};
	}

	if (text.startsWith('<')) {
		return { message: fallbackMessageForStatus(status), status };
	}

	return { message: redactKeys(text), status };
}

function fallbackMessageForStatus(status?: number): string {
	switch (status) {
		case 401:
			return 'The provider rejected your credentials. Update them in Settings > Providers.';
		case 402:
			return 'Your provider account has no remaining credits or reached its spend limit.';
		case 403:
			return 'The provider denied access to this model or region.';
		case 404:
			return 'This model is unavailable on the selected provider.';
		case 413:
			return "This conversation exceeds the model's context limit. Start a new thread or reduce attachments.";
		case 429:
			return 'The provider rate limit was reached. Try again shortly, or switch to another provider.';
		case 408:
		case 500:
		case 502:
		case 503:
		case 504:
		case 529:
			return 'The provider is temporarily unavailable. Try again in a moment, or switch to another provider.';
		default:
			return 'The provider returned an error. Try again, or switch to another provider.';
	}
}

function classifyMessage(
	message: string,
	status?: number,
	code?: string
): Exclude<RunErrorCategory, 'all_providers_failed'> {
	const combined = code ? `${code} ${message}` : message;

	if (
		status === 401 ||
		/invalid_api_key|authentication_error|unauthenticated|api_key_invalid|invalid api key|incorrect api key|api key.*(not valid|invalid|rejected|expired|leaked)|invalid credentials|rejected your credentials|update your credentials in settings|rejected the subscription token|isn't signed in|not connected|no longer connected|no longer configured|add a(n)? (api )?key|add a token|add a service account|authentication failed|session has expired|token.*expired|ip not authorized/i.test(
			combined
		)
	) {
		return 'authentication';
	}

	if (
		status === 402 ||
		/insufficient_quota|credit_balance_exhausted|enforced_spend_limit_reached|payment_required|insufficient_credits|quota_for_entity_exceeded|customer_verification_required|billing_disabled|credit balance|insufficient credits|insufficient (account )?funds|no remaining credits|spend(ing)? limit|spend cap|budget limit|account budget|payment required|payment method|billing|prepaid credits|purchase credits|exceeded your current quota/i.test(
			combined
		)
	) {
		return 'billing';
	}

	if (
		status === 429 ||
		/usage limit|rate limit|rate_limit|too many requests|quota exceeded|resource_exhausted|slow down/i.test(
			combined
		)
	) {
		return 'rate_limit';
	}

	if (
		/content_policy|content (filter|policy)|usage policy|blocked.*(safety|moderation|guardrail|policy)|refused to respond|prompt injection/i.test(
			combined
		)
	) {
		return 'content_policy';
	}

	if (
		status === 413 ||
		/context_length_exceeded|context (limit|length)|prompt is too long|too many tokens|maximum context|exceeds the maximum number of tokens|request too large|payload too large/i.test(
			combined
		)
	) {
		return 'context_length';
	}

	if (
		status === 404 ||
		/model_not_found|model.*(not found|does not exist|unavailable)|no endpoints found|does not serve/i.test(
			combined
		)
	) {
		return 'model_unavailable';
	}

	if (
		status === 403 ||
		/permission_denied|permission_error|access_denied|denied access|access denied|permission denied|not supported in your (country|region)|country.*not supported|needs the .* plan|service_tier|verification required|allowlist|zero_data_retention/i.test(
			combined
		)
	) {
		return 'permission';
	}

	if (
		(status !== undefined && (status === 408 || status >= 500)) ||
		/temporarily unavailable|at capacity|overloaded|service unavailable|bad gateway|gateway timeout|timed out|internal server error|connection could not be recovered/i.test(
			combined
		)
	) {
		return 'unavailable';
	}

	return 'generic';
}

function parseMultiProviderFailure(raw: string): ProviderFailureEntry[] | null {
	const lines = raw.trim().split('\n');

	if (lines.length < 2 || lines[0].trim() !== 'Every provider failed.') {
		return null;
	}

	const entries: ProviderFailureEntry[] = [];

	for (const line of lines.slice(1)) {
		const trimmed = line.trim();

		if (!trimmed) continue;

		const colonIndex = trimmed.indexOf(': ');

		if (colonIndex <= 0) {
			entries.push({
				provider: null,
				label: 'Provider',
				message: unwrapRawProviderError(trimmed).message
			});
			continue;
		}

		const label = trimmed.slice(0, colonIndex).trim();
		const detail = trimmed.slice(colonIndex + 2).trim();
		const provider = labelToProvider.get(label.toLowerCase()) ?? null;
		entries.push({
			provider,
			label,
			message: unwrapRawProviderError(detail).message
		});
	}

	return entries.length > 0 ? entries : null;
}

export function formatRunError(raw: string): FormattedRunError {
	const multi = parseMultiProviderFailure(raw);

	if (multi) {
		return {
			category: 'all_providers_failed',
			title: 'Every provider failed',
			tone: 'error',
			message: raw.trim(),
			entries: multi,
			showProviderSettingsAction: true,
			showDocsLink: true
		};
	}

	const { message, status, code } = unwrapRawProviderError(raw);
	const category = classifyMessage(message, status, code);

	switch (category) {
		case 'authentication':
			return {
				category,
				title: 'Authentication failed',
				tone: 'error',
				message,
				showProviderSettingsAction: true,
				showDocsLink: false
			};
		case 'billing':
			return {
				category,
				title: 'Billing or credit limit reached',
				tone: 'warning',
				message,
				showProviderSettingsAction: true,
				showDocsLink: true
			};
		case 'rate_limit':
			return {
				category,
				title: /usage limit/i.test(message) ? 'Usage limit reached' : 'Rate limit reached',
				tone: 'warning',
				message,
				showProviderSettingsAction: true,
				showDocsLink: true
			};
		case 'permission':
			return {
				category,
				title: 'Access denied',
				tone: 'error',
				message,
				showProviderSettingsAction: true,
				showDocsLink: false
			};
		case 'model_unavailable':
			return {
				category,
				title: 'Model unavailable',
				tone: 'warning',
				message,
				showProviderSettingsAction: true,
				showDocsLink: false
			};
		case 'context_length':
			return {
				category,
				title: 'Context limit exceeded',
				tone: 'warning',
				message,
				showProviderSettingsAction: false,
				showDocsLink: false
			};
		case 'content_policy':
			return {
				category,
				title: 'Blocked by content filter',
				tone: 'warning',
				message,
				showProviderSettingsAction: false,
				showDocsLink: false
			};
		case 'unavailable':
			return {
				category,
				title: 'Provider temporarily unavailable',
				tone: 'warning',
				message,
				showProviderSettingsAction: false,
				showDocsLink: true
			};
		case 'generic':
			return {
				category,
				title: "Run couldn't continue",
				tone: 'warning',
				message,
				showProviderSettingsAction: false,
				showDocsLink: false
			};
	}
}

const URL_PATTERN = /https:\/\/[^\s<>()]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

const TRUSTED_LINK_DOMAINS = [
	'usesprocket.dev',
	'openai.com',
	'chatgpt.com',
	'anthropic.com',
	'claude.ai',
	'claude.com',
	'google.com',
	'googleapis.com',
	'openrouter.ai',
	'vercel.com',
	'opencode.ai',
	'morphllm.com',
	'x.ai'
] as const;

function isTrustedLinkUrl(urlString: string): boolean {
	try {
		const parsed = new URL(urlString);

		if (parsed.protocol !== 'https:') return false;

		const host = parsed.hostname.toLowerCase();

		return TRUSTED_LINK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
	} catch {
		return false;
	}
}

export function parseMessageSegments(text: string): MessageSegment[] {
	const segments: MessageSegment[] = [];
	let lastIndex = 0;

	for (const match of text.matchAll(URL_PATTERN)) {
		const start = match.index ?? 0;
		const rawUrl = match[0];
		const trimmedUrl = rawUrl.replace(TRAILING_PUNCTUATION, '');

		if (!isTrustedLinkUrl(trimmedUrl)) continue;

		if (start > lastIndex) {
			segments.push({ type: 'text', value: text.slice(lastIndex, start) });
		}

		segments.push({ type: 'link', href: trimmedUrl, label: trimmedUrl });
		lastIndex = start + trimmedUrl.length;
	}

	if (lastIndex < text.length) {
		segments.push({ type: 'text', value: text.slice(lastIndex) });
	}

	return segments;
}
