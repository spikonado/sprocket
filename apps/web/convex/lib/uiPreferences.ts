import { v, type Infer } from 'convex/values';
import type { DatabaseReader } from '@convex/_generated/server';
import { vServiceTier } from '@convex/lib/validators';

export const vThreadTitleModel = v.object({
	model: v.string(),
	reasoningEffort: v.string(),
	serviceTier: vServiceTier
});

export const defaultThreadTitleModel: Infer<typeof vThreadTitleModel> = {
	model: 'gpt-6-luna',
	reasoningEffort: 'high',
	serviceTier: 'standard'
};

export async function getUiPreferences(db: DatabaseReader, userId: string) {
	return await db
		.query('uiPreferences')
		.withIndex('by_userId', (query) => query.eq('userId', userId))
		.unique();
}
