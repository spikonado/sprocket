import { expect, spyOn, test } from 'bun:test';
import { OauthException, type User } from '@workos-inc/node';
import { beginPricingSignIn, completePricingSignIn, createPricingAuthServer } from './auth-server';

function fakeCookies() {
	const jar = new Map<string, string>();

	const cookies = {
		get: (name: string) => {
			const value = jar.get(name);

			return value === undefined ? undefined : { value };
		},
		set: (name: string, value: string) => jar.set(name, value),
		delete: (name: string) => jar.delete(name)
	};

	return { jar, cookies };
}

const user: User = {
	object: 'user',
	id: 'user_1',
	email: 'ada@example.com',
	emailVerified: true,
	profilePictureUrl: null,
	name: null,
	firstName: null,
	lastName: null,
	lastSignInAt: null,
	locale: null,
	createdAt: new Date('2026-01-01T00:00:00.000Z'),
	updatedAt: new Date('2026-01-01T00:00:00.000Z'),
	externalId: null,
	metadata: {}
};

function fakeServer() {
	const server = createPricingAuthServer('sk_test', 'x'.repeat(32), 'client_test');
	const { userManagement } = server.workos;

	spyOn(userManagement, 'getAuthorizationUrlWithPKCE').mockResolvedValue({
		url: 'https://api.workos.com/authorize',
		state: 'state-1',
		codeVerifier: 'verifier-1'
	});

	const authenticateWithCode = spyOn(userManagement, 'authenticateWithCode').mockResolvedValue({
		user,
		accessToken: 'access-token',
		refreshToken: 'refresh-token',
		sealedSession: 'sealed-session'
	});

	return { server, authenticateWithCode };
}

test('a reused or expired code asks the browser to sign in again', async () => {
	const { server, authenticateWithCode } = fakeServer();
	const { jar, cookies } = fakeCookies();
	authenticateWithCode.mockRejectedValue(new OauthException(400, 'req_1', 'invalid_grant', '', {}));

	await beginPricingSignIn(server, cookies, new URL('https://usesprocket.dev/api/pricing/sign-in'));
	expect(
		await completePricingSignIn(
			server,
			cookies,
			new URL('https://usesprocket.dev/pricing/callback?code=code-1&state=state-1')
		)
	).toBeNull();
	expect(jar.size).toBe(0);
});
