import type { CompletionProvider } from '@convex/lib/validators';

/** Every provider except Sprocket's own, which needs no credential. */
export type ConnectableProvider = Exclude<CompletionProvider, 'spikonado'>;

export const completionProviderLabels: Record<CompletionProvider, string> = {
	spikonado: 'Sprocket',
	openai: 'OpenAI API',
	chatgpt: 'ChatGPT Subscription',
	grok: 'Grok Subscription',
	claude: 'Claude Subscription',
	anthropic: 'Anthropic API',
	vercel: 'Vercel AI Gateway',
	openrouter: 'OpenRouter',
	opencode: 'OpenCode Zen',
	'opencode-go': 'OpenCode Go',
	muse: 'Muse Code Subscription',
	morph: 'Morph',
	google: 'Gemini API',
	xai: 'xAI API',
	vertex: 'Google Vertex AI',
	azure: 'Microsoft Azure',
	neon: 'Neon AI Gateway'
};
