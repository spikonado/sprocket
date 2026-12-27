import { defineApp } from 'convex/server';
import { v } from 'convex/values';
import migrations from '@convex-dev/migrations/convex.config';
import exa from '@exalabs/convex-exa/convex.config';
import workpool from '@convex-dev/workpool/convex.config';
import posthog from '@posthog/convex/events-only/convex.config';

const app = defineApp({
	env: {
		DODO_PAYMENTS_API_KEY: v.optional(v.string()),
		DODO_PAYMENTS_ENVIRONMENT: v.optional(v.string()),
		DODO_PAYMENTS_TOP_UP_PRODUCT_ID: v.optional(v.string()),
		DODO_PAYMENTS_WEBHOOK_SECRET: v.optional(v.string()),
		SPROCKET_MARKETING_ORIGIN: v.optional(v.string()),
		MCP_OAUTH_ORIGIN: v.optional(v.string()),
		EXA_API_KEY: v.string(),
		CONTEXT_DEV_API_KEY: v.string(),
		FIRECRAWL_API_KEY: v.string(),
		GOOGLE_WORKSPACE_CLIENT_ID: v.optional(v.string()),
		GOOGLE_WORKSPACE_CLIENT_SECRET: v.optional(v.string()),
		GOOGLE_WORKSPACE_PREVIEW_USERS: v.optional(v.string()),
		WORKOS_CLIENT_ID: v.string(),
		WORKOS_API_KEY: v.optional(v.string()),
		AGENTCARD_CLIENT_ID: v.optional(v.string()),
		AGENTCARD_CLIENT_SECRET: v.optional(v.string()),
		AGENTCARD_WEBHOOK_SECRET: v.optional(v.string()),
		MODEL_GATEWAY_URL: v.optional(v.string()),
		MODEL_GATEWAY_TOKEN_SECRET: v.optional(v.string()),
		POSTHOG_PROJECT_TOKEN: v.string(),
		R2_ACCOUNT_ID: v.optional(v.string()),
		R2_ACCESS_KEY_ID: v.optional(v.string()),
		R2_SECRET_ACCESS_KEY: v.optional(v.string()),
		R2_BUCKET: v.optional(v.string())
	}
});

app.use(exa, { env: { EXA_API_KEY: app.env.EXA_API_KEY } });

app.use(posthog, {
	env: {
		POSTHOG_PROJECT_TOKEN: app.env.POSTHOG_PROJECT_TOKEN,
		POSTHOG_HOST: 'https://eu.i.posthog.com'
	}
});

app.use(migrations);

app.use(workpool, { name: 'webSearchWorkpool' });

export default app;
