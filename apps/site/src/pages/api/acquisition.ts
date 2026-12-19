import type { APIRoute } from 'astro';
import { PUBLIC_CONVEX_URL, PUBLIC_POSTHOG_KEY } from 'astro:env/client';
import { waitUntil } from '@vercel/functions';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import { acquisitionCookie } from '@/lib/analytics/acquisition';
import { convexClientWithTimeout } from '@/lib/convex-client';
import { isSameOriginPost } from '@/lib/pricing/auth-server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
	if (!isSameOriginPost(request)) return new Response(null, { status: 403 });
	const acquisitionId = z.uuidv4().safeParse(cookies.get(acquisitionCookie)?.value);
	const url = PUBLIC_CONVEX_URL?.trim();

	if (url && PUBLIC_POSTHOG_KEY?.trim() && acquisitionId.success) {
		const token = z.uuidv4().safeParse(await request.text());

		if (token.success) {
			cookies.delete(acquisitionCookie, { path: '/', secure: true });
			waitUntil(redeem(url, token.data, acquisitionId.data));
		}
	}

	return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};

// The app may still be polling the loopback server. Finish even if the visitor closes the tab.
async function redeem(url: string, token: string, acquisitionId: string) {
	const client = convexClientWithTimeout(url, 2500);

	for (const delay of [0, 500, 1500, 3000, 5000]) {
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));

		if (await client.mutation(api.acquisition.redeem, { token, acquisitionId }).catch(() => false))
			return;
	}
}
