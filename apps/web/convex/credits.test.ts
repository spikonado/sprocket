import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { creditExpiresAt } from '@convex/lib/credits';
import { chargeUsage, gatewayQuotaStatus } from '@convex/lib/quota';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/tiers';
import {
	initConvexTest,
	insertUser,
	seedTiers,
	sendDodoWebhook,
	stubDodoEnv,
	type ConvexTestInstance
} from './test.setup';

const DAY = 86_400_000;
const DOLLAR = MODEL_USAGE_UNITS_PER_DOLLAR;

type DodoPayment = {
	payment_id: string;
	status: string;
	created_at: string;
	customer: { customer_id: string };
	metadata: Record<string, string>;
	product_cart: { product_id: string; quantity: number }[] | null;
	refund_status?: 'partial' | 'full';
	refunds: { status: string }[];
	disputes: object[];
};

function dodoPayment(overrides: Partial<DodoPayment> = {}): DodoPayment {
	return {
		payment_id: 'pay_pack',
		status: 'succeeded',
		created_at: new Date().toISOString(),
		customer: { customer_id: 'cus_owner' },
		metadata: {
			userId: 'owner',
			creditUnits: String(10 * DOLLAR),
			creditExpiresAfterCount: '30',
			creditExpiresAfterUnit: 'day'
		},
		product_cart: [{ product_id: 'prod_pack', quantity: 1 }],
		refunds: [],
		disputes: [],
		...overrides
	};
}

function stubPayments(payments: DodoPayment[]) {
	stubDodoEnv();
	vi.stubGlobal('fetch', async (input: Request | string | URL) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const found = payments.find((payment) => url.pathname === `/payments/${payment.payment_id}`);

		return found ? Response.json(found) : Response.json({ message: 'Not found' }, { status: 404 });
	});
}

async function setup() {
	const t = initConvexTest();
	await seedTiers(t);
	await t.run((ctx) => insertUser(ctx, 'owner', 'cus_owner'));

	return t;
}

function readGrants(t: ConvexTestInstance) {
	return t.run((ctx) => ctx.db.query('creditGrants').collect());
}

function insertGrant(
	t: ConvexTestInstance,
	paymentId: string,
	{ units = 10 * DOLLAR, expiresAt = Date.now() + 30 * DAY, revoked = false } = {}
) {
	return t.run((ctx) =>
		ctx.db.insert('creditGrants', {
			userId: 'owner',
			paymentId,
			productId: 'prod_pack',
			units,
			used: 0,
			expiresAt,
			revokedAt: revoked ? Date.now() : undefined
		})
	);
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('credit pack grants', () => {
	it.each([
		['2027-01-31T12:00:00.000Z', 30, 'day', '2027-03-02T12:00:00.000Z'],
		['2027-01-31T12:00:00.000Z', 1, 'month', '2027-02-28T12:00:00.000Z'],
		['2027-11-15T08:30:00.000Z', 3, 'month', '2028-02-15T08:30:00.000Z'],
		['2028-02-29T00:00:00.000Z', 1, 'year', '2029-02-28T00:00:00.000Z']
	] as const)('expires a pack paid at %s after %i %s at %s', (paidAt, count, unit, expected) => {
		expect(creditExpiresAt(Date.parse(paidAt), { count, unit })).toBe(Date.parse(expected));
	});

	it('grants a paid pack once per payment on its checkout terms and ignores other payments', async () => {
		const t = await setup();
		const payment = dodoPayment();
		stubPayments([]);

		for (const [type, data] of [
			['payment.succeeded', payment],
			['payment.succeeded', payment],
			['payment.succeeded', dodoPayment({ payment_id: 'pay_renewal', product_cart: null })],
			[
				'payment.succeeded',
				dodoPayment({
					payment_id: 'pay_subscription',
					metadata: { userId: 'owner' },
					product_cart: [{ product_id: 'prod_pro', quantity: 1 }]
				})
			],
			['payment.failed', dodoPayment({ payment_id: 'pay_failed', status: 'failed' })]
		] as const) {
			expect((await sendDodoWebhook(t, type, data)).status).toBe(204);
		}

		const grants = await readGrants(t);
		expect(grants).toMatchObject([
			{
				userId: 'owner',
				paymentId: 'pay_pack',
				productId: 'prod_pack',
				units: 10 * DOLLAR,
				used: 0,
				expiresAt: Date.parse(payment.created_at) + 30 * DAY
			}
		]);
		expect(grants[0]?.revokedAt).toBeUndefined();
	});

	it.each([
		['refund.succeeded', undefined, 'succeeded', false],
		['refund.succeeded', 'full', 'pending', false],
		['dispute.won', 'full', 'succeeded', false],
		['refund.succeeded', 'full', 'succeeded', true]
	] as const)('revokes without charging: %s %s %s', async (type, aggregate, status, disputed) => {
		const t = await setup();
		await insertGrant(t, 'pay_pack');
		await t.run((ctx) => chargeUsage(ctx, 'owner', 21 * DOLLAR));
		const disputes = disputed ? [{ dispute_status: 'dispute_opened' }] : [];
		stubPayments([dodoPayment({ refund_status: aggregate, refunds: [{ status }], disputes })]);

		expect((await sendDodoWebhook(t, type, { payment_id: 'pay_pack' })).status).toBe(204);
		const owner = t.withIdentity({ subject: 'owner' });
		const usage = await owner.query(api.usage.getMyUsage, { now: Date.now() });
		expect(usage.meters[0]?.used).toBe(15 * DOLLAR);
		expect(usage.credits).toBeUndefined();
	});

	it.each(['partial', 'full'] as const)('recovers usage once starting with %s', async (initial) => {
		const t = await setup();
		await t.run((ctx) => chargeUsage(ctx, 'owner', 21 * DOLLAR));
		await insertGrant(t, 'pay_pack');
		await t.run((ctx) => chargeUsage(ctx, 'owner', 0));
		await insertGrant(t, 'pay_other', { units: 2 * DOLLAR });

		const payment = dodoPayment({ refund_status: initial, refunds: [{ status: 'succeeded' }] });
		stubPayments([payment]);
		const owner = t.withIdentity({ subject: 'owner' });

		const refund = async () => {
			const response = await sendDodoWebhook(t, 'refund.succeeded', { payment_id: 'pay_pack' });
			expect(response.status).toBe(204);

			return owner.query(api.usage.getMyUsage, { now: Date.now() });
		};

		if (initial === 'partial') {
			expect(await refund()).toMatchObject({ credits: { remaining: 2 * DOLLAR } });
			payment.refund_status = 'full';
		}

		expect(await refund()).toMatchObject({ meters: [{ used: 19 * DOLLAR }] });
		expect(await refund()).toMatchObject({ meters: [{ used: 19 * DOLLAR }] });
	});

	it('revokes a pack on any refund or dispute, whatever the event order, and keeps it revoked', async () => {
		const t = await setup();
		const refunded = dodoPayment({ payment_id: 'pay_refunded' });
		const disputed = dodoPayment({ payment_id: 'pay_disputed' });
		stubPayments([{ ...refunded, refunds: [{ status: 'succeeded' }] }, disputed]);

		await sendDodoWebhook(t, 'refund.succeeded', { payment_id: 'pay_refunded' });
		await sendDodoWebhook(t, 'payment.succeeded', refunded);
		await sendDodoWebhook(t, 'payment.succeeded', disputed);
		await sendDodoWebhook(t, 'dispute.opened', { payment_id: 'pay_disputed' });
		await sendDodoWebhook(t, 'dispute.won', { payment_id: 'pay_disputed' });

		const grants = await readGrants(t);
		expect(grants.map(({ paymentId, revokedAt }) => ({ paymentId, revoked: !!revokedAt }))).toEqual(
			[
				{ paymentId: 'pay_refunded', revoked: true },
				{ paymentId: 'pay_disputed', revoked: true }
			]
		);
		expect(
			await t.withIdentity({ subject: 'owner' }).query(api.usage.getMyUsage, { now: Date.now() })
		).not.toHaveProperty('credits');
	});
});

describe('credit pack draw', () => {
	it('uses the allowance first, then credits in expiry order, including later purchases', async () => {
		const t = await setup();
		const now = Date.now();
		const late = await insertGrant(t, 'pay_late', { units: 5 * DOLLAR, expiresAt: now + 60 * DAY });
		const soon = await insertGrant(t, 'pay_soon', { units: 2 * DOLLAR, expiresAt: now + 10 * DAY });
		await insertGrant(t, 'pay_expired', { expiresAt: now - 1 });
		await insertGrant(t, 'pay_revoked', { revoked: true });
		const asOwner = t.withIdentity({ subject: 'owner' });
		const usage = () => asOwner.query(api.usage.getMyUsage, { now: Date.now() });

		const used = (id: typeof late) =>
			t.run(async (ctx) => (await ctx.db.get('creditGrants', id))?.used);

		await t.run((ctx) => chargeUsage(ctx, 'owner', 16 * DOLLAR));

		expect(await usage()).toMatchObject({
			exhausted: false,
			meters: [{ used: 15 * DOLLAR, limit: 15 * DOLLAR }],
			credits: { remaining: 6 * DOLLAR, nextExpiresAt: now + 10 * DAY, nextExpiringAmount: DOLLAR }
		});
		expect([await used(soon), await used(late)]).toEqual([DOLLAR, 0]);

		await t.run((ctx) => chargeUsage(ctx, 'owner', 3 * DOLLAR));
		expect([await used(soon), await used(late)]).toEqual([2 * DOLLAR, 2 * DOLLAR]);
		expect(await t.run((ctx) => gatewayQuotaStatus(ctx, 'owner'))).toMatchObject({
			exhausted: false
		});

		await t.run((ctx) => chargeUsage(ctx, 'owner', 4 * DOLLAR));

		expect(await used(late)).toBe(5 * DOLLAR);
		expect(await usage()).toMatchObject({
			exhausted: true,
			meters: [{ used: 16 * DOLLAR }]
		});
		expect(await t.run((ctx) => gatewayQuotaStatus(ctx, 'owner'))).toMatchObject({
			exhausted: true
		});

		const small = await insertGrant(t, 'pay_small', { units: DOLLAR, expiresAt: now + 5 * DAY });
		const covered = await usage();
		expect(covered.exhausted).toBe(true);
		expect(covered.credits).toBeUndefined();
		expect(await t.run((ctx) => gatewayQuotaStatus(ctx, 'owner'))).toMatchObject({
			exhausted: true
		});

		const large = await insertGrant(t, 'pay_large', { units: 2 * DOLLAR });
		expect(await usage()).toMatchObject({
			meters: [{ used: 15 * DOLLAR }],
			credits: {
				remaining: 2 * DOLLAR,
				nextExpiresAt: now + 30 * DAY,
				nextExpiringAmount: 2 * DOLLAR
			}
		});
		expect(await t.run((ctx) => gatewayQuotaStatus(ctx, 'owner'))).toMatchObject({
			exhausted: false
		});
		await t.run((ctx) => chargeUsage(ctx, 'owner', DOLLAR));

		expect([await used(small), await used(large)]).toEqual([DOLLAR, DOLLAR]);
		expect(await usage()).toMatchObject({
			exhausted: false,
			meters: [{ used: 15 * DOLLAR }],
			credits: { remaining: DOLLAR }
		});
	});
});
