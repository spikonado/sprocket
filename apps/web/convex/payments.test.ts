import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api, internal } from '@convex/_generated/api';
import {
	createQueuedRun,
	initConvexTest,
	seedOwnedThread,
	type ConvexTestInstance
} from '@convex/test.setup';

const stripeTokens = {
	url: 'https://api.stripe.com/v1/tokens',
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	body: 'card[number]=4242424242424242'
};

type MockAuthorization = {
	status: string;
	execution_mode?: string;
	approvalUrl?: string | null;
	replay_attempted?: boolean;
};

type MockAuthorizations = { create?: MockAuthorization; read?: MockAuthorization };

const awaitingApproval: MockAuthorization = {
	status: 'awaiting_approval',
	approvalUrl: 'https://vault.agentcard.sh/authorize?id=cauth_1'
};

function agentcardApi(authorizations: MockAuthorizations = {}) {
	const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);

		if (url.endsWith('/api/v2/oauth/token')) {
			return Response.json({ access_token: 'org-token', expires_in: 3600 });
		}

		if (url.includes('/api/v2/checkout/recognizers')) {
			return Response.json([
				{
					psp: 'stripe',
					hosts: ['^api\\.stripe\\.com$'],
					match: 'api\\.stripe\\.com/v1/(payment_methods|tokens)'
				}
			]);
		}

		if (url.endsWith('/api/v2/checkout/authorizations') && init?.method === 'POST') {
			return Response.json({
				id: 'cauth_1',
				amount: 2306,
				currency: 'usd',
				poll_interval_ms: 2000,
				...(authorizations.create ?? awaitingApproval)
			});
		}

		if (url.endsWith('/api/v2/vault_sessions/vs_1')) {
			return Response.json({
				id: 'vs_1',
				status: 'linked',
				user_id: 'usr_x',
				external_user_id: 'buyer'
			});
		}

		if (url.endsWith('/api/v2/checkout/authorizations/cauth_1/cancel')) {
			return Response.json({ id: 'cauth_1', status: 'declined' });
		}

		if (url.endsWith('/api/v2/checkout/authorizations/cauth_1') && authorizations.read) {
			return Response.json({
				id: 'cauth_1',
				amount: 2306,
				currency: 'usd',
				...authorizations.read
			});
		}

		throw new Error(`Unexpected Agentcard call: ${url}`);
	});

	vi.stubGlobal('fetch', fetchMock);

	return fetchMock;
}

async function startRun(t: ConvexTestInstance, subject: string) {
	const { asUser, threadId } = await seedOwnedThread(t, subject);
	const executionSecret = `payments-secret-${subject}`;

	const { runId } = await createQueuedRun(
		t,
		asUser,
		threadId,
		`payments-${subject}`,
		executionSecret
	);

	const auth = { runId, claimId: `payments-claim-${subject}`, executionSecret };
	await t.mutation(api.agentRuntime.start, auth);

	return { asUser, threadId, auth };
}

const checkout = {
	attemptId: 'attempt-1',
	checkoutOrigin: 'https://shop.example.com',
	amount: '23.06',
	currency: 'USD',
	psp: 'stripe',
	request: stripeTokens
};

describe('Agentcard payments', () => {
	beforeEach(() => {
		vi.stubEnv('AGENTCARD_CLIENT_ID', 'client');
		vi.stubEnv('AGENTCARD_CLIENT_SECRET', 'secret');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it('records a purchase Agentcard pays without asking and shows its approval card only once it needs one', async () => {
		const t = initConvexTest();

		const authorizations: MockAuthorizations = {
			create: { status: 'awaiting_approval', execution_mode: 'autopilot', approvalUrl: null }
		};

		const fetchMock = agentcardApi(authorizations);
		const { asUser, threadId, auth } = await startRun(t, 'buyer');
		await t.mutation(internal.payments.saveAgentcardUser, {
			userId: 'buyer',
			agentcardUserId: 'usr_buyer'
		});

		const created = await t.action(api.payments.checkoutCreate, { ...auth, ...checkout });

		if (created.status !== 'awaiting_approval') throw new Error('Expected a purchase.');

		expect(await t.action(api.payments.checkoutCreate, { ...auth, ...checkout })).toEqual(created);
		expect(
			fetchMock.mock.calls.filter(
				([url, init]) =>
					String(url).endsWith('/api/v2/checkout/authorizations') && init?.method === 'POST'
			)
		).toHaveLength(1);
		expect(await asUser.query(api.payments.pendingThreadApprovals, { threadId })).toEqual([]);
		expect(await asUser.query(api.payments.listMyPurchases, {})).toEqual([
			expect.objectContaining({ status: 'awaiting_approval' })
		]);

		authorizations.read = { ...awaitingApproval, execution_mode: 'user_approval' };
		await t.action(api.payments.checkoutPoll, { ...auth, purchaseId: created.purchaseId });

		expect(await asUser.query(api.payments.pendingThreadApprovals, { threadId })).toEqual([
			expect.objectContaining({ approvalUrl: awaitingApproval.approvalUrl })
		]);
	});

	it('records the status Agentcard creates a purchase with', async () => {
		const t = initConvexTest();
		agentcardApi({ create: { status: 'approved', execution_mode: 'autopilot' } });
		const { asUser, auth } = await startRun(t, 'buyer');
		await t.mutation(internal.payments.saveAgentcardUser, {
			userId: 'buyer',
			agentcardUserId: 'usr_buyer'
		});

		expect(await t.action(api.payments.checkoutCreate, { ...auth, ...checkout })).toMatchObject({
			status: 'awaiting_approval'
		});
		expect(await asUser.query(api.payments.listMyPurchases, {})).toEqual([
			expect.objectContaining({ status: 'approved' })
		]);
	});

	it('reports an expiry after the device may have sent the card as an unknown outcome', async () => {
		const t = initConvexTest();
		const authorization = { status: 'expired', replay_attempted: false };
		agentcardApi({ read: authorization });
		const { auth } = await startRun(t, 'buyer');
		await t.mutation(internal.payments.saveAgentcardUser, {
			userId: 'buyer',
			agentcardUserId: 'usr_buyer'
		});

		const created = await t.action(api.payments.checkoutCreate, { ...auth, ...checkout });

		if (created.status !== 'awaiting_approval') throw new Error('Expected a purchase.');

		const purchase = { ...auth, purchaseId: created.purchaseId };

		expect(await t.action(api.payments.checkoutPoll, purchase)).toMatchObject({
			status: 'expired'
		});
		expect(await t.action(api.payments.checkoutCancel, purchase)).toEqual({ status: 'expired' });

		authorization.replay_attempted = true;

		expect(await t.action(api.payments.checkoutPoll, purchase)).toMatchObject({
			status: 'outcome_unknown'
		});
		expect(await t.action(api.payments.checkoutCancel, purchase)).toEqual({
			status: 'outcome_unknown'
		});
	});

	it('hides a purchase whose payment the store rejected until a charge settles', async () => {
		const t = initConvexTest();
		agentcardApi();
		const { asUser, auth } = await startRun(t, 'buyer');
		await t.mutation(internal.payments.saveAgentcardUser, {
			userId: 'buyer',
			agentcardUserId: 'usr_buyer'
		});

		const created = await t.action(api.payments.checkoutCreate, { ...auth, ...checkout });

		if (created.status !== 'awaiting_approval') throw new Error('Expected a purchase.');

		await t.action(api.payments.reportOrder, {
			...auth,
			purchaseId: created.purchaseId,
			outcome: 'failed'
		});
		await t.mutation(internal.payments.updatePurchase, {
			authorizationId: 'cauth_1',
			status: 'approved'
		});

		expect(await asUser.query(api.payments.listMyPurchases, {})).toEqual([]);

		await t.mutation(internal.payments.updatePurchase, {
			authorizationId: 'cauth_1',
			status: 'settled'
		});

		expect(await asUser.query(api.payments.listMyPurchases, {})).toEqual([
			expect.objectContaining({ status: 'settled' })
		]);
	});
});
