// @ts-check

import { defineConfig, envField, fontProviders } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import posthog from '@posthog/rollup-plugin';
import tailwindcss from '@tailwindcss/vite';
import vercel from '@astrojs/vercel';
import { SITE_URL } from './src/lib/seo.ts';

const { POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID, VERCEL_GIT_COMMIT_SHA } = process.env;

const posthogSourceMaps =
	POSTHOG_PERSONAL_API_KEY && POSTHOG_PROJECT_ID
		? [
				posthog({
					personalApiKey: POSTHOG_PERSONAL_API_KEY,
					projectId: POSTHOG_PROJECT_ID,
					host: 'https://eu.i.posthog.com',
					sourcemaps: { releaseName: 'usesprocket.dev', releaseVersion: VERCEL_GIT_COMMIT_SHA }
				})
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
		'/cancellation-policy': '/refunds'
	},
	session: false,
	security: {
		csp: {
			// Sources follow https://posthog.com/docs/advanced/content-security-policy so replay,
			// surveys, and the PostHog and Vercel toolbars all load.
			directives: ["worker-src 'self' blob: data:"],
			scriptDirective: {
				resources: [
					"'self'",
					'https://kpg.spikonado.com',
					'https://*.posthog.com',
					'https://vercel.live'
				]
			},
			// Surveys and both toolbars inject <style> elements, which hashes can't cover.
			styleDirective: {
				resources: ["'self'", "'unsafe-inline'", 'https://*.posthog.com', 'https://vercel.live']
			}
		}
	},
	integrations: [
		sitemap({
			filter: (page) => !page.includes('/api/') && !page.endsWith('/signed-in')
		}),
		react()
	],
	adapter: vercel(),
	env: {
		schema: {
			PUBLIC_POSTHOG_KEY: envField.string({ context: 'client', access: 'public', optional: true }),
			PUBLIC_CONVEX_URL: envField.string({ context: 'client', access: 'public', optional: true }),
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
		plugins: [
			tailwindcss(),
			// Matches vercel.json: the demo's KiCanvas frame has an opaque origin, so its script loads with CORS.
			// Astro's dev server blocks cross-site subresources from the front of its stack, so this goes ahead of it.
			{
				name: 'demo-kicanvas-cors',
				configureServer(server) {
					return () => {
						const { stack } = server.middlewares.use('/demo/kicanvas/', (req, res, next) => {
							delete req.headers['sec-fetch-site'];
							res.setHeader('Access-Control-Allow-Origin', '*');
							next();
						});

						const corsEntry = stack.pop();

						if (corsEntry) stack.unshift(corsEntry);
					};
				}
			},
			...posthogSourceMaps
		]
	}
});
