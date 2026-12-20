// @vitest-environment jsdom
import posthog from 'posthog-js';
import { expect, it, vi } from 'vitest';
import { initAnalytics } from './analytics';
import { authState, type AuthUser } from './auth';

const user: AuthUser = {
	id: 'user-a',
	email: 'a@example.com',
	firstName: null,
	lastName: null,
	profilePictureUrl: null
};

it('separates account sessions and keeps super properties through account changes', () => {
	vi.stubEnv('PROD', true);
	const markInternal = vi.spyOn(posthog, 'setInternalOrTestUser');

	vi.stubGlobal(
		'fetch',
		vi.fn(() => new Promise(() => {}))
	);
	authState.set({ ...authState.getSnapshot(), isReady: true, isLoading: false, user });
	initAnalytics({ env: { PUBLIC_POSTHOG_KEY: 'phc_test' }, machine: true, version: '1.2.3' });
	expect(markInternal).not.toHaveBeenCalled();
	expect(posthog.get_distinct_id()).toBe(user.id);

	const nextUser = { ...user, id: 'user-b', email: 'b@example.com', firstName: '  Mary Jane  ' };
	const firstSession = posthog.get_session_id();
	const identified: string[] = [];
	const firstNames: unknown[] = [];

	const unsubscribe = posthog.on('eventCaptured', ({ event, properties, $set }) => {
		if (event === '$identify') identified.push(properties.distinct_id);

		const updates = $set ?? properties.$set;

		if (updates) firstNames.push(updates.first_name);
	});

	authState.update((state) => ({ ...state, user: nextUser }));
	authState.update((state) => ({ ...state, user: { ...nextUser, firstName: ' ' } }));
	unsubscribe();

	expect(firstNames).toEqual(['Mary', null]);
	expect(identified).toEqual([nextUser.id]);
	expect(posthog.get_session_id()).not.toBe(firstSession);
	expect(posthog.get_property('site')).toBe('sprocket_app');

	authState.update((state) => ({ ...state, user: null }));

	expect(posthog.get_distinct_id()).not.toBe(nextUser.id);
	expect(posthog.get_property('site')).toBe('sprocket_app');
	expect(posthog.get_property('app_version')).toBe('1.2.3');
});
