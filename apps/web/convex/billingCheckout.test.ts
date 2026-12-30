import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import { matchesBillingInterval, readDodoEnvironment } from '@convex/lib/dodoProducts';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/usageMeters';
import { LIVE_SUBSCRIPTION_CHECKOUT_ERROR } from './dodo';
import { initConvexTest, insertUser, seedTiers, type ConvexTestInstance } from './test.setup';

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

function stubDodo({
	subscriptionStatuses = [],
	onDemand = false,
	session = { payment_id: null, payment_status: null },
	charge = () => Response.json({ payment_id: 'pay_charge' }),
	payments = []
}: {
	subscriptionStatuses?: string[];
	onDemand?: boolean;
	session?: { payment_id: string | null; payment_status: string | null } | null;
	charge?: () => Response;
	payments?: { payment_id: string; status: string; metadata: Record<string, string> }[];
} = {}): Request[] {
	vi.stubEnv('DODO_PAYMENTS_API_KEY', 'test_key');
	vi.stubEnv('DODO_PAYMENTS_ENVIRONMENT', 'test_mode');
	vi.stubEnv('DODO_PAYMENTS_WEBHOOK_SECRET', 'whsec_test');
	vi.stubEnv('SPROCKET_MARKETING_ORIGIN', 'https://spikonado.com/');
	vi.stubEnv('DODO_PAYMENTS_TOP_UP_PRODUCT_ID', 'prod_top_up');
	const requests: Request[] = [];

	vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(input, init);
		requests.push(request.clone());
		const path = new URL(request.url).pathname;

		if (path === '/customers') return Response.json({ customer_id: 'cus_new' });

		if (path === '/subscriptions') {
			return Response.json({
				items: subscriptionStatuses.map((status) => ({ status, on_demand: onDemand }))
			});
		}

		if (path === '/subscriptions/sub_mandate/charge') return charge();

		if (path === '/payments') {
			const query = new URL(request.url).searchParams;
			const size = Number(query.get('page_size'));
			const start = Number(query.get('page_number')) * size;

			return Response.json({ items: payments.slice(start, start + size) });
		}

		if (path.startsWith('/payments/')) {
			return Response.json(payments.find((payment) => path.endsWith(payment.payment_id)));
		}

		if (path === '/checkouts') {
			return Response.json({ session_id: 'cks_1', checkout_url: 'https://checkout.example/cks_1' });
		}

		if (path.startsWith('/checkouts/')) {
			return session
				? Response.json({ id: path.split('/').at(-1), created_at: new Date(), ...session })
				: Response.json({ message: 'Not found' }, { status: 404 });
		}

		throw new Error(`Unexpected Dodo request: ${path}`);
	});

	return requests;
}

function paths(requests: Request[]) {
	return requests.map((request) => `${request.method} ${new URL(request.url).pathname}`);
}

function owner(t: ConvexTestInstance) {
	return t.withIdentity({ subject: 'owner', email: 'owner@example.com' });
}

describe('Dodo product mapping', () => {
	it('accepts only monthly and annual recurring schedules for their mapped products', () => {
		expect(matchesBillingInterval('monthly', 1, 'Month')).toBe(true);
		expect(matchesBillingInterval('monthly', 1, 'Year')).toBe(false);
		expect(matchesBillingInterval('annual', 1, 'Year')).toBe(true);
		expect(matchesBillingInterval('annual', 12, 'Month')).toBe(true);
		expect(matchesBillingInterval('annual', 1, 'Month')).toBe(false);
	});

	it('rejects unknown Dodo environments', () => {
		expect(readDodoEnvironment({ DODO_PAYMENTS_ENVIRONMENT: 'live_mode' })).toBe('live_mode');
		expect(() => readDodoEnvironment({ DODO_PAYMENTS_ENVIRONMENT: 'production' })).toThrow(
			'DODO_PAYMENTS_ENVIRONMENT must be test_mode or live_mode.'
		);
	});

	it('rejects a product assigned to more than one tier or interval', async () => {
		const t = initConvexTest();
		await t.run(async (ctx) => {
			await ctx.db.insert('tiers', {
				tierId: 'pro',
				label: 'Pro',
				monthly: 1,
				monthlyProductId: 'prod_shared'
			});
			await ctx.db.insert('tiers', {
				tierId: 'team',
				label: 'Team',
				monthly: 1,
				annualProductId: 'prod_shared'
			});
		});

		await expect(
			t.query(internal.pricing.getTierProduct, { tierId: 'team', interval: 'annual' })
		).rejects.toThrow('Dodo product "prod_shared" is assigned more than once.');
	});
});

describe('checkout', () => {
	it('creates the customer and a session tagged with the user', async () => {
		const t = initConvexTest();
		await seedTiers(t);
		const requests = stubDodo();

		await expect(
			owner(t).action(api.billing.checkout, { tier: 'pro', interval: 'annual' })
		).resolves.toEqual({
			checkout_url: 'https://checkout.example/cks_1',
			mode: 'test',
			attemptId: 'cks_1'
		});

		expect(paths(requests)).toEqual(['POST /customers', 'POST /checkouts']);
		expect(await requests[1]?.json()).toMatchObject({
			product_cart: [{ product_id: 'prod_pro_annual', quantity: 1 }],
			metadata: { userId: 'owner' },
			customer: { customer_id: 'cus_new' },
			return_url: 'https://spikonado.com/pricing?checkout=return&tier=pro',
			cancel_url: 'https://spikonado.com/pricing?checkout=cancel&tier=pro'
		});
		await expect(
			t.query(internal.billingCustomers.getDodoCustomerId, { userId: 'owner' })
		).resolves.toBe('cus_new');
	});

	it.each([
		[['cancelled', 'paused'], false, false],
		[['active'], true, true],
		[['cancelled', 'expired', 'failed'], false, true]
	])(
		'with subscriptions %j (mandate: %s), starts a session: %s',
		async (subscriptionStatuses, onDemand, allowed) => {
			const t = initConvexTest();
			await seedTiers(t);
			await t.run((ctx) => insertUser(ctx, 'owner', 'cus_owner'));
			const requests = stubDodo({ subscriptionStatuses, onDemand });
			const result = owner(t).action(api.billing.checkout, { tier: 'pro', interval: 'monthly' });

			if (allowed) await expect(result).resolves.toMatchObject({ attemptId: 'cks_1' });
			else await expect(result).rejects.toThrow(LIVE_SUBSCRIPTION_CHECKOUT_ERROR);

			expect(new URL(requests[0]?.url ?? '').searchParams.get('customer_id')).toBe('cus_owner');
			expect(paths(requests).includes('POST /checkouts')).toBe(allowed);
		}
	);

	it('refuses checkout before calling Dodo when payments are not configured', async () => {
		const t = initConvexTest();
		await seedTiers(t);
		const requests = stubDodo();
		vi.stubEnv('DODO_PAYMENTS_API_KEY', undefined);

		await expect(
			owner(t).action(api.billing.checkout, { tier: 'pro', interval: 'monthly' })
		).rejects.toThrow('Payments are not configured.');
		expect(requests).toEqual([]);
	});

	it('sells credits plus the processing fee and saves the payment method, even to a subscriber', async () => {
		const t = initConvexTest();
		await t.run((ctx) => insertUser(ctx, 'owner', 'cus_owner'));
		const requests = stubDodo({ subscriptionStatuses: ['active'] });

		for (const creditCents of [49, 1000.5]) {
			await expect(owner(t).action(api.billing.checkoutTopUp, { creditCents })).rejects.toThrow(
				'Add at least $0.50 of credits.'
			);
		}

		await expect(
			owner(t).action(api.billing.checkoutTopUp, { creditCents: 1_000 })
		).resolves.toMatchObject({ attemptId: 'cks_1' });

		expect(paths(requests)).toEqual(['POST /checkouts']);
		expect(await requests[0]?.json()).toMatchObject({
			product_cart: [{ product_id: 'prod_top_up', quantity: 1 }],
			subscription_data: {
				on_demand: { mandate_only: false, product_price: 1_130, product_currency: 'USD' }
			},
			metadata: {
				userId: 'owner',
				creditUnits: String(10 * MODEL_USAGE_UNITS_PER_DOLLAR),
				creditExpiresAfterCount: '1',
				creditExpiresAfterUnit: 'year'
			},
			feature_flags: { allow_discount_code: false },
			customer: { customer_id: 'cus_owner' },
			return_url: 'https://spikonado.com/pricing?checkout=return&credits=10'
		});

		vi.stubEnv('DODO_PAYMENTS_TOP_UP_PRODUCT_ID', undefined);
		await expect(
			owner(t).action(api.billing.checkoutTopUp, { creditCents: 1_000 })
		).rejects.toThrow('Credits are not available right now.');
	});
});

describe('charging the saved payment method', () => {
	const chargePath = 'POST /subscriptions/sub_mandate/charge';

	async function setup(usable = true) {
		const t = initConvexTest();
		await t.run(async (ctx) => {
			await insertUser(ctx, 'owner', 'cus_owner');
			await ctx.db.insert('creditMandates', {
				userId: 'owner',
				dodoSubscriptionId: 'sub_mandate',
				usable,
				syncedAt: Date.now()
			});
		});

		const charge = (attemptId: string, creditCents = 2_500) =>
			owner(t).action(api.billing.chargeTopUp, { creditCents, attemptId });

		const readStatus = (attemptId: string) =>
			owner(t).action(api.billing.getTopUpStatus, { attemptId });

		return { t, charge, readStatus };
	}

	function chargeCount(requests: Request[]) {
		return paths(requests).filter((path) => path === chargePath).length;
	}

	it('charges the credits plus the fee once per attempt, with metadata for this charge', async () => {
		const { t, charge, readStatus } = await setup();

		const requests = stubDodo({
			payments: [{ payment_id: 'pay_charge', status: 'succeeded', metadata: {} }]
		});

		await charge('attempt');
		const pending = await t.query(internal.topUps.getPending, { userId: 'owner' });

		if (!pending) throw new Error('Expected a pending charge');

		// A lookup started before the charge returned its payment ID and found no payment.
		await t.mutation(internal.topUps.settle, { topUpId: pending.topUpId, status: 'failed' });
		await charge('attempt');
		await expect(charge('attempt', 5_000)).rejects.toThrow('different amount');

		expect(chargeCount(requests)).toBe(1);
		expect(await requests[0]?.json()).toMatchObject({
			product_price: 2_753,
			product_currency: 'USD',
			metadata: {
				userId: 'owner',
				creditUnits: String(25 * MODEL_USAGE_UNITS_PER_DOLLAR),
				topUpId: pending.topUpId
			}
		});
		await expect(readStatus('attempt')).resolves.toEqual({
			status: 'succeeded',
			creditsAdded: false
		});
		await expect(
			t
				.withIdentity({ subject: 'other' })
				.action(api.billing.getTopUpStatus, { attemptId: 'attempt' })
		).resolves.toBeNull();
	});

	it('never repeats a charge with an unknown outcome, and finds its payment by metadata', async () => {
		const { charge, readStatus } = await setup();
		const payments: { payment_id: string; status: string; metadata: Record<string, string> }[] = [];

		const requests = stubDodo({
			charge: () => Response.json({ message: 'Unavailable' }, { status: 500 }),
			payments
		});

		await charge('attempt');
		await expect(charge('second')).rejects.toThrow('still being processed');
		await expect(readStatus('attempt')).resolves.toMatchObject({ status: 'pending' });
		expect(chargeCount(requests)).toBe(1);

		const { metadata } = await requests[0]!.json();
		payments.push(
			{ payment_id: 'pay_other', status: 'failed', metadata: {} },
			{ payment_id: 'pay_found', status: 'succeeded', metadata }
		);
		await expect(readStatus('attempt')).resolves.toMatchObject({ status: 'succeeded' });
	});

	it('keeps a missing payment pending, blocks another purchase, and reports it', async () => {
		const { t, charge, readStatus } = await setup();
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		const payments: { payment_id: string; status: string; metadata: Record<string, string> }[] = [];

		const requests = stubDodo({
			charge: () => Response.json({ message: 'Unavailable' }, { status: 500 }),
			payments
		});

		await charge('attempt');
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(report).toHaveBeenCalledWith(expect.stringContaining('has no payment'));
		await expect(charge('second')).rejects.toThrow('still being processed');
		await expect(
			owner(t).action(api.billing.checkoutTopUp, { creditCents: 1_000 })
		).rejects.toThrow('still being processed');
		await expect(readStatus('attempt')).resolves.toMatchObject({ status: 'pending' });
		expect(chargeCount(requests)).toBe(1);
		expect(paths(requests)).not.toContain('POST /checkouts');

		// The payment turns up late, behind a full page of others.
		const { metadata } = await requests[0]!.json();
		payments.push(
			...Array.from({ length: 100 }, (_, index) => ({
				payment_id: `pay_${index}`,
				status: 'failed',
				metadata: {}
			})),
			{ payment_id: 'pay_late', status: 'succeeded', metadata }
		);
		await expect(readStatus('attempt')).resolves.toMatchObject({ status: 'succeeded' });
		report.mockRestore();
	});

	it('reports a refused charge without repeating it', async () => {
		const { charge, readStatus } = await setup();

		const requests = stubDodo({
			charge: () => Response.json({ message: 'Payment pending' }, { status: 409 })
		});

		await expect(charge('attempt')).rejects.toThrow('Another payment is still being processed.');
		expect(chargeCount(requests)).toBe(1);
		await expect(readStatus('attempt')).resolves.toMatchObject({ status: 'failed' });
	});

	it('sends a top-up back to checkout when the mandate cannot be charged', async () => {
		const { charge } = await setup(false);
		const requests = stubDodo();

		await expect(charge('attempt')).rejects.toThrow('Continue to checkout');
		expect(requests).toEqual([]);
	});
});

describe('getCheckoutStatus', () => {
	it.each([
		[{ payment_id: null, payment_status: null }, { status: 'awaiting_payment' }],
		[{ payment_id: 'pay_1', payment_status: 'processing' }, { status: 'pending' }],
		[{ payment_id: 'pay_1', payment_status: 'cancelled' }, { status: 'failed' }],
		[
			{ payment_id: 'pay_1', payment_status: 'succeeded' },
			{ status: 'succeeded', activated: false, creditsAdded: false }
		]
	])('maps Dodo session %j to %j', async (session, expected) => {
		const t = initConvexTest();
		await seedTiers(t);
		stubDodo({ session });

		await expect(
			owner(t).action(api.billing.getCheckoutStatus, { attemptId: 'cks_1' })
		).resolves.toEqual({ attemptId: 'cks_1', mode: 'test', ...expected });
	});

	it('reports activation once the mirror grants a paid plan, and credits once the payment is granted', async () => {
		const t = initConvexTest();
		await seedTiers(t);
		stubDodo({ session: { payment_id: 'pay_1', payment_status: 'succeeded' } });
		await t.run(async (ctx) => {
			await ctx.db.insert('subscriptions', {
				userId: 'owner',
				dodoSubscriptionId: 'sub_owner',
				dodoProductId: 'prod_pro',
				status: 'active',
				billingPeriodStart: Date.now() - 60_000,
				billingPeriodEnd: Date.now() + 60_000,
				cancelAtNextBillingDate: false,
				syncedAt: Date.now()
			});
			await ctx.db.insert('creditGrants', {
				userId: 'owner',
				paymentId: 'pay_1',
				productId: 'prod_pack',
				units: 1,
				used: 0,
				expiresAt: Date.now() + 60_000
			});
		});

		await expect(
			owner(t).action(api.billing.getCheckoutStatus, { attemptId: 'cks_1' })
		).resolves.toMatchObject({ status: 'succeeded', activated: true, creditsAdded: true });
	});

	it('rejects a session Dodo does not know', async () => {
		const t = initConvexTest();
		stubDodo({ session: null });

		await expect(
			owner(t).action(api.billing.getCheckoutStatus, { attemptId: 'legacy-attempt' })
		).rejects.toThrow('Unknown checkout attempt.');
	});
});
