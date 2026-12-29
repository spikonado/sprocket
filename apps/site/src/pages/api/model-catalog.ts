import type { APIRoute } from 'astro';
import { GATEWAY_API_PREFIX } from '@convex/lib/gatewayProtocol';

export const prerender = false;

const catalogUrl = `https://ai-gateway.spikonado.com${GATEWAY_API_PREFIX}/v1/models`;

export const GET: APIRoute = async () => {
	try {
		const response = await fetch(catalogUrl, {
			headers: { accept: 'application/json' },
			signal: AbortSignal.timeout(4_000),
			redirect: 'manual',
			cf: { cacheTtl: 60 }
		});

		if (!response.ok) return new Response(null, { status: 502 });

		return Response.json(await response.json());
	} catch {
		return new Response(null, { status: 502 });
	}
};
