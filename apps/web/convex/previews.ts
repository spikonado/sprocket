import { v } from 'convex/values';
import { internalMutation } from '@convex/_generated/server';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/tiers';

const TIERS = [
	{ tierId: 'free', label: 'Free', dollars: 0 },
	{ tierId: 'lite', label: 'Lite', dollars: 20 },
	{ tierId: 'pro', label: 'Pro', dollars: 100 },
	{ tierId: 'ultra', label: 'Ultra', dollars: 300 }
];

export const seed = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (await ctx.db.query('tiers').first()) {
			return null;
		}

		for (const { tierId, label, dollars } of TIERS) {
			await ctx.db.insert('tiers', {
				tierId,
				label,
				monthly: dollars * MODEL_USAGE_UNITS_PER_DOLLAR
			});
		}

		return null;
	}
});
