import { describe, expect, it } from 'vitest';
import { formatRunError, parseMessageSegments } from './provider-errors';

describe('formatRunError', () => {
	it('categorizes authentication, billing, rate limit, permission, model, context, content, and outage errors', () => {
		expect(
			formatRunError(
				'OpenAI API: Incorrect API key provided. Update your credentials in Settings > Providers.'
			)
		).toMatchObject({
			category: 'authentication',
			title: 'Authentication failed',
			showProviderSettingsAction: true
		});

		expect(
			formatRunError(
				'Google Gemini: API key not valid. Please pass a valid API key. Update your credentials in Settings > Providers.'
			)
		).toMatchObject({
			category: 'authentication',
			title: 'Authentication failed',
			showProviderSettingsAction: true
		});

		expect(
			formatRunError(
				'OpenRouter: Invalid credentials. Update your credentials in Settings > Providers.'
			)
		).toMatchObject({
			category: 'authentication',
			title: 'Authentication failed',
			showProviderSettingsAction: true
		});

		expect(formatRunError('ChatGPT credentials cannot refresh yet. Retry later.')).toMatchObject({
			category: 'authentication',
			showProviderSettingsAction: true
		});

		expect(
			formatRunError('Anthropic API: Your credit balance is too low to access the Anthropic API.')
		).toMatchObject({
			category: 'billing',
			title: 'Billing or credit limit reached',
			showProviderSettingsAction: true,
			showDocsLink: true
		});

		expect(
			formatRunError(
				"Your ChatGPT subscription's usage limit for connected apps has been reached. Review your limits at https://chatgpt.com/settings/usage, or switch to another provider."
			)
		).toMatchObject({
			category: 'rate_limit',
			title: 'Usage limit reached',
			showProviderSettingsAction: true,
			showDocsLink: true
		});

		expect(
			formatRunError('Google Vertex AI: Permission denied on resource project.')
		).toMatchObject({
			category: 'permission',
			title: 'Access denied',
			showProviderSettingsAction: true
		});

		expect(formatRunError('OpenRouter: No endpoints found for this model.')).toMatchObject({
			category: 'model_unavailable',
			title: 'Model unavailable',
			showProviderSettingsAction: true
		});

		expect(
			formatRunError('Anthropic API: prompt is too long: 210000 tokens > 200000 maximum')
		).toMatchObject({
			category: 'context_length',
			title: 'Context limit exceeded',
			showProviderSettingsAction: false
		});

		expect(formatRunError('The model response was blocked by a content filter.')).toMatchObject({
			category: 'content_policy',
			title: 'Blocked by content filter',
			showProviderSettingsAction: false
		});

		expect(
			formatRunError(
				'OpenRouter is temporarily unavailable. Try again in a moment, or switch to another provider.'
			)
		).toMatchObject({
			category: 'unavailable',
			title: 'Provider temporarily unavailable',
			showDocsLink: true
		});
	});

	it('unwraps raw provider JSON errors and redacts echoed API keys', () => {
		const formatted = formatRunError(
			'Provider response error: status 401 Unauthorized: {"error":{"message":"Incorrect API key provided: sk-proj-1234567890abcdefghijklmnop.","code":"invalid_api_key"}} (request id: req_123)'
		);

		expect(formatted.category).toBe('authentication');
		expect(formatted.message).toBe('Incorrect API key provided: [redacted].');
		expect(formatted.message).not.toContain('sk-proj-');
		expect(formatted.message).not.toContain('req_123');
	});

	it('parses multi-provider failure breakdowns into structured provider entries', () => {
		const formatted = formatRunError(
			'Every provider failed.\nSpikonado: We are currently at capacity, please try again later.\nOpenAI API: Incorrect API key provided.\nAnthropic API: Your credit balance is too low.'
		);

		expect(formatted.category).toBe('all_providers_failed');
		expect(formatted.title).toBe('Every provider failed');
		expect(formatted.showProviderSettingsAction).toBe(true);
		expect(formatted.entries).toEqual([
			{
				provider: 'spikonado',
				label: 'Spikonado',
				message: 'We are currently at capacity, please try again later.'
			},
			{
				provider: 'openai',
				label: 'OpenAI API',
				message: 'Incorrect API key provided.'
			},
			{
				provider: 'anthropic',
				label: 'Anthropic API',
				message: 'Your credit balance is too low.'
			}
		]);
	});
});

describe('parseMessageSegments', () => {
	it('splits inline https URLs cleanly while keeping trailing punctuation outside links', () => {
		expect(
			parseMessageSegments(
				'Review your limits at https://chatgpt.com/settings/usage, or switch to another provider.'
			)
		).toEqual([
			{ type: 'text', value: 'Review your limits at ' },
			{
				type: 'link',
				href: 'https://chatgpt.com/settings/usage',
				label: 'https://chatgpt.com/settings/usage'
			},
			{ type: 'text', value: ', or switch to another provider.' }
		]);
	});

	it('leaves untrusted https URLs as plain text', () => {
		expect(parseMessageSegments('Visit https://untrusted.example/phish for more details.')).toEqual(
			[
				{
					type: 'text',
					value: 'Visit https://untrusted.example/phish for more details.'
				}
			]
		);
	});
});
