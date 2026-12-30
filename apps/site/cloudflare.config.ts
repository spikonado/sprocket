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
		assets: { htmlHandling: 'drop-trailing-slash' },
		env: {
			WORKOS_API_KEY: bindings.secret(),
			WORKOS_COOKIE_PASSWORD: bindings.secret()
		}
	}
});
