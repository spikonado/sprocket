import type { APIRoute } from 'astro';
import { PUBLIC_CONVEX_URL, PUBLIC_POSTHOG_KEY } from 'astro:env/client';
import { waitUntil } from 'cloudflare:workers';
import { regexes } from 'zod/mini';
import { api } from '@convex/_generated/api';
import { ACQUISITION_COOKIE } from '@/lib/analytics/acquisition';
import { convexClientWithTimeout } from '@/lib/convex-client';
import { isSameOriginPost } from '@/lib/pricing/auth-server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
	if (!isSameOriginPost(request)) return new Response(null, { status: 403 });
	const acquisitionId = cookies.get(ACQUISITION_COOKIE)?.value;
	const url = PUBLIC_CONVEX_URL?.trim();
	const response = new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

	if (!url || !PUBLIC_POSTHOG_KEY?.trim() || !acquisitionId || !regexes.uuid4.test(acquisitionId)) {
		return response;
	}

	const token = await request.text();

	if (!regexes.uuid4.test(token)) return response;
	// Let the cookie expire. Another tab may have recorded a newer install action.
	waitUntil(redeem(url, token, acquisitionId));

	return response;
};

// The app may still be polling the loopback server. Finish even if the visitor closes the tab.
async function redeem(url: string, token: string, acquisitionId: string) {
	const client = convexClientWithTimeout(url, 2500);

	for (const delay of [0, 500, 1500, 3000, 5000]) {
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));

		const done = await client
			.mutation(api.acquisition.redeem, { token, acquisitionId })
			.catch(() => false);

		if (done) return;
	}
}
