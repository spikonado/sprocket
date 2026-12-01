import { v } from 'convex/values';
import { internalMutation, internalQuery } from '@convex/_generated/server';
import { resolveCustomerOwner } from '@convex/billingCustomers';
import { posthog } from '@convex/lib/analytics';
import { RENEWAL_GRACE_MS, tierForProduct } from '@convex/lib/tiers';
import { vSubscriptionStatus } from '@convex/lib/validators';

export const sync = internalMutation({
	args: {
		fetchedAt: v.number(),
		dodoCustomerId: v.string(),
		metadataUserId: v.optional(v.string()),
		subscription: v.object({
			dodoSubscriptionId: v.string(),
			dodoProductId: v.string(),
			status: vSubscriptionStatus,
			billingPeriodStart: v.number(),
			billingPeriodEnd: v.number(),
			cancelAtNextBillingDate: v.boolean()
		})
	},
	returns: v.null(),
	handler: async (ctx, { fetchedAt, dodoCustomerId, metadataUserId, subscription }) => {
		const existing = await ctx.db
			.query('subscriptions')
			.withIndex('by_dodoSubscriptionId', (query) =>
				query.eq('dodoSubscriptionId', subscription.dodoSubscriptionId)
			)
			.unique();

		if (existing && (existing.syncedAt ?? 0) > fetchedAt) return null;

		const userId =
			existing?.userId ?? (await resolveCustomerOwner(ctx, dodoCustomerId, metadataUserId));

		if (!userId) {
			console.error(
				`Dodo subscription ${subscription.dodoSubscriptionId} belongs to unknown customer ${dodoCustomerId}.`
			);

			return null;
		}

		const row = {
			...subscription,
			userId,
			syncedAt: fetchedAt,
			quotaResetAt: existing?.quotaResetAt
		};

		if (existing) await ctx.db.replace('subscriptions', existing._id, row);
		else await ctx.db.insert('subscriptions', row);

		const [currentTier, previousTier] = await Promise.all([
			tierForProduct(ctx, subscription.dodoProductId),
			existing?.dodoProductId && existing.dodoProductId !== subscription.dodoProductId
				? tierForProduct(ctx, existing.dodoProductId)
				: Promise.resolve(null)
		]);

		const plan = currentTier?.row.tierId ?? null;
		const interval = currentTier?.interval ?? null;

		const price =
			interval === 'annual' ? currentTier?.row.annualPrice : currentTier?.row.monthlyPrice;

		const amountUsd = price ? price.amountMinor / 100 : null;
		const currency = price?.currency ?? 'USD';

		const becameActive = subscription.status === 'active' && existing?.status !== 'active';

		const renewed =
			subscription.status === 'active' &&
			existing?.status === 'active' &&
			subscription.billingPeriodStart > (existing.billingPeriodStart ?? 0);

		const changedPlan =
			existing !== null &&
			existing.dodoProductId !== undefined &&
			existing.dodoProductId !== subscription.dodoProductId;

		const cancelled =
			existing !== null &&
			((subscription.status !== 'active' && existing.status === 'active') ||
				(!existing.cancelAtNextBillingDate && subscription.cancelAtNextBillingDate));

		const personSet = {
			plan_tier: subscription.status === 'active' && plan ? plan : 'free',
			subscription_status: subscription.status,
			billing_interval: subscription.status === 'active' ? interval : null
		};

		if (becameActive) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'subscription_started',
				properties: {
					plan,
					interval,
					amount_usd: amountUsd,
					currency,
					dodo_subscription_id: subscription.dodoSubscriptionId,
					$set: personSet
				}
			});
		} else if (renewed) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'subscription_renewed',
				properties: {
					plan,
					interval,
					amount_usd: amountUsd,
					currency,
					dodo_subscription_id: subscription.dodoSubscriptionId,
					$set: personSet
				}
			});
		}

		if (changedPlan && !becameActive) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'subscription_changed',
				properties: {
					from_plan: previousTier?.row.tierId ?? null,
					to_plan: plan,
					interval,
					dodo_subscription_id: subscription.dodoSubscriptionId,
					$set: personSet
				}
			});
		}

		if (cancelled) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'subscription_cancelled',
				properties: {
					plan,
					interval,
					status: subscription.status,
					cancel_at_period_end: subscription.cancelAtNextBillingDate,
					dodo_subscription_id: subscription.dodoSubscriptionId,
					$set: personSet
				}
			});
		}

		return null;
	}
});

export const listOverdue = internalQuery({
	args: { now: v.number() },
	returns: v.array(v.string()),
	handler: async (ctx, { now }) => {
		const rows = await ctx.db
			.query('subscriptions')
			.withIndex('by_status_and_billingPeriodEnd', (query) =>
				query.eq('status', 'active').lt('billingPeriodEnd', now - RENEWAL_GRACE_MS)
			)
			.order('desc')
			.take(100);

		return rows.flatMap((row) => (row.dodoSubscriptionId ? [row.dodoSubscriptionId] : []));
	}
});
