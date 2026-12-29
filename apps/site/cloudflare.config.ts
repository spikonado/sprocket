import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
	accountId: '4c278214f8252ac246945256364c2f39',
	worker: {
		name: 'usesprocket',
		entrypoint: './src/worker.ts',
		compatibilityDate: '2026-12-29',
		compatibilityFlags: ['nodejs_compat'],
		domains: ['usesprocket.dev'],
		workersDev: false,
		previewUrls: true,
		// The Worker adds Markdown negotiation and discovery headers to pages, so it runs before
		// static pages. Hashed build assets skip it.
		assets: { htmlHandling: 'drop-trailing-slash', runWorkerFirst: ['/*', '!/_astro/*'] },
		env: {
			ASSETS: bindings.assets(),
			WORKOS_API_KEY: bindings.secret(),
			WORKOS_COOKIE_PASSWORD: bindings.secret()
		}
	}
});
