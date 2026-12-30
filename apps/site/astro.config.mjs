// @ts-check

import { defineConfig, envField, fontProviders } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import posthog from '@posthog/rollup-plugin';
import tailwindcss from '@tailwindcss/vite';
import cloudflare from '@astrojs/cloudflare';
import markdownPages from './src/integrations/markdown-pages.ts';
import { SITE_URL } from './src/lib/seo.ts';

const { POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID, GITHUB_SHA } = process.env;

const posthogSourceMaps =
	POSTHOG_PERSONAL_API_KEY && POSTHOG_PROJECT_ID
		? [
				{
					...posthog({
						personalApiKey: POSTHOG_PERSONAL_API_KEY,
						projectId: POSTHOG_PROJECT_ID,
						host: 'https://eu.i.posthog.com',
						sourcemaps: { releaseName: 'usesprocket.dev', releaseVersion: GITHUB_SHA }
					}),
					// Astro's build-time image bundle has no source map, and the upload fails on that.
					applyToEnvironment: (/** @type {{ name: string }} */ environment) =>
						environment.name !== 'astroImageService'
				}
			]
		: [];

export default defineConfig({
	site: SITE_URL,
	trailingSlash: 'never',
	redirects: {
		'/tos': '/terms',
		'/terms-of-service': '/terms',
		'/terms-of-use': '/terms',
		'/terms-and-conditions': '/terms',
		'/privacy-policy': '/privacy',
		'/privacy-notice': '/privacy',
		'/refund': '/refunds',
		'/refund-policy': '/refunds',
		'/refunds-policy': '/refunds',
		'/cancellation-policy': '/refunds',
		'/docs/use/vercel.md': { status: 308, destination: '/docs/use/integrations.md' },
		'/docs/use/vercel': { status: 308, destination: '/docs/use/integrations' },
		'/docs/reference/settings.md': { status: 308, destination: '/docs/reference/configuration.md' },
		'/docs/reference/settings': { status: 308, destination: '/docs/reference/configuration' },
		'/docs/quickstart.md': { status: 308, destination: '/docs/index.md' },
		'/docs/quickstart': { status: 308, destination: '/docs' }
	},
	session: false,
	security: {
		csp: {
			// Sources follow https://posthog.com/docs/advanced/content-security-policy so replay,
			// surveys, and the PostHog toolbar all load.
			directives: ["worker-src 'self' blob: data:"],
			scriptDirective: {
				resources: ["'self'", 'https://kpg.spikonado.com', 'https://*.posthog.com']
			},
			// Surveys and the toolbar inject <style> elements, which hashes can't cover.
			styleDirective: {
				resources: ["'self'", "'unsafe-inline'", 'https://*.posthog.com']
			}
		}
	},
	integrations: [
		sitemap({
			filter: (page) => !page.includes('/api/') && !page.endsWith('/signed-in')
		}),
		react(),
		markdownPages()
	],
	// Prerendering runs in Node because og.png and apple-touch-icon.png render with sharp.
	adapter: cloudflare({ imageService: 'compile', prerenderEnvironment: 'node' }),
	env: {
		schema: {
			PUBLIC_POSTHOG_KEY: envField.string({ context: 'client', access: 'public', optional: true }),
			PUBLIC_CONVEX_URL: envField.string({ context: 'client', access: 'public', optional: true }),
			GITHUB_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true }),
			WORKOS_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
			WORKOS_COOKIE_PASSWORD: envField.string({
				context: 'server',
				access: 'secret',
				optional: true
			})
		}
	},
	fonts: [
		{
			provider: fontProviders.local(),
			name: 'Geist',
			cssVariable: '--font-geist-sans',
			options: {
				variants: [
					{
						src: ['@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'],
						weight: '100 900',
						style: 'normal'
					}
				]
			}
		},
		{
			provider: fontProviders.local(),
			name: 'Geist Serif',
			cssVariable: '--font-geist-serif',
			fallbacks: ['serif'],
			options: {
				variants: [
					{
						src: ['@fontsource/geist-serif/files/geist-serif-latin-400-normal.woff2'],
						weight: 400,
						style: 'normal'
					}
				]
			}
		},
		{
			provider: fontProviders.local(),
			name: 'Geist Mono',
			cssVariable: '--font-geist-mono',
			fallbacks: ['monospace'],
			options: {
				variants: [
					{
						src: ['@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2'],
						weight: '100 900',
						style: 'normal'
					}
				]
			}
		}
	],

	vite: {
		plugins: [tailwindcss(), ...posthogSourceMaps]
	}
});
