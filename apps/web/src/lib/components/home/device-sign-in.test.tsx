import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SignInStatus } from '$lib/types/sprocket';
import { useDeviceSignIn, type SignInApi } from './device-sign-in';

const popup = { closed: false, close: vi.fn(), location: { replace: vi.fn() }, opener: null };

beforeEach(() => {
	popup.closed = false;
	vi.stubGlobal(
		'open',
		vi.fn(() => popup)
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const waiting: SignInStatus = {
	state: 'waiting',
	url: 'https://vercel.com/oauth/device',
	code: null
};

function mount() {
	const api = {
		fetchConnectorSignIn: vi.fn<SignInApi['fetchConnectorSignIn']>(async () => ({ state: 'idle' })),
		startConnectorSignIn: vi.fn<SignInApi['startConnectorSignIn']>(async () => waiting),
		cancelConnectorSignIn: vi.fn<SignInApi['cancelConnectorSignIn']>(async () => ({
			state: 'idle'
		}))
	};

	const signedIn = vi.fn();

	const { result, unmount } = renderHook(() =>
		useDeviceSignIn(api, 'user-a', { connector: 'vercel' }, signedIn)
	);

	return { api, result, signedIn, unmount };
}

it('keeps installation pending until device authentication completes', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { api, result, signedIn } = mount();
	const completed = vi.fn();
	let installation: Promise<void>;
	act(() => result.current.prepare());
	expect(api.startConnectorSignIn).not.toHaveBeenCalled();
	act(() => {
		installation = result.current.start().then(completed);
	});
	await waitFor(() => expect(result.current.status).toEqual(waiting));
	expect(api.startConnectorSignIn).toHaveBeenCalledWith('user-a', { connector: 'vercel' });
	expect(popup.location.replace).toHaveBeenCalledWith(waiting.url);
	expect(window.open).toHaveBeenCalledOnce();
	expect(completed).not.toHaveBeenCalled();
	await act(() => vi.advanceTimersByTimeAsync(2000));
	await installation!;
	expect(completed).toHaveBeenCalledOnce();
	expect(signedIn).toHaveBeenCalledOnce();
	expect(result.current.status.state).toBe('idle');
});

it('cancels machine authentication when its browser window closes', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { api, result } = mount();
	api.fetchConnectorSignIn.mockResolvedValue(waiting);
	let installation: Promise<unknown>;
	act(() => {
		installation = result.current.start().catch((error: Error) => error.message);
	});
	await waitFor(() => expect(result.current.status).toEqual(waiting));
	popup.closed = true;
	await act(() => vi.advanceTimersByTimeAsync(500));
	expect(await installation!).toBe('The sign-in window was closed.');
	expect(api.cancelConnectorSignIn).toHaveBeenCalledWith('user-a', { connector: 'vercel' });
});

it('accepts completed authentication when the provider closes its window', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { api, result, signedIn } = mount();
	let installation: Promise<void>;
	act(() => {
		installation = result.current.start();
	});
	await waitFor(() => expect(result.current.status).toEqual(waiting));
	popup.closed = true;
	await act(() => vi.advanceTimersByTimeAsync(500));
	await installation!;
	expect(signedIn).toHaveBeenCalledOnce();
	expect(api.cancelConnectorSignIn).not.toHaveBeenCalled();
});

it('cancels pending authentication when the installation view is closed', async () => {
	const { api, result, unmount } = mount();
	let installation: Promise<unknown>;
	act(() => {
		installation = result.current.start().catch((error: Error) => error.message);
	});
	await waitFor(() => expect(result.current.status).toEqual(waiting));
	unmount();
	expect(await installation!).toBe('Sign-in was cancelled.');
	expect(api.cancelConnectorSignIn).toHaveBeenCalledWith('user-a', { connector: 'vercel' });
});

it.each(['start', 'poll', 'transport'] as const)(
	'rejects installation when the device sign-in fails during %s',
	async (failure) => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { api, result, signedIn } = mount();

		if (failure === 'start') {
			api.startConnectorSignIn.mockResolvedValue({ state: 'failed', error: 'Sign-in failed.' });
		} else if (failure === 'poll') {
			api.fetchConnectorSignIn.mockResolvedValue({ state: 'failed', error: 'Sign-in failed.' });
		} else {
			api.fetchConnectorSignIn.mockRejectedValue(new Error('Sign-in failed.'));
		}

		let installation: Promise<unknown>;
		act(() => {
			installation = result.current.start().catch((error: Error) => error.message);
		});
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(await installation!).toBe('Sign-in failed.');
		expect(result.current.status).toEqual({ state: 'failed', error: 'Sign-in failed.' });
		expect(signedIn).not.toHaveBeenCalled();
	}
);

it('waits for a pending start and machine cancellation before rejecting installation', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { api, result, signedIn } = mount();
	const starting = Promise.withResolvers<SignInStatus>();
	const cancelling = Promise.withResolvers<SignInStatus>();
	api.startConnectorSignIn.mockReturnValue(starting.promise);
	api.cancelConnectorSignIn.mockReturnValue(cancelling.promise);
	const rejected = vi.fn();
	let installation: Promise<unknown>;
	act(() => {
		installation = result.current.start().catch(rejected);
	});
	let cancellation: Promise<void>;
	act(() => {
		cancellation = result.current.cancel();
	});
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(api.cancelConnectorSignIn).not.toHaveBeenCalled();
	expect(rejected).not.toHaveBeenCalled();
	await act(async () => starting.resolve(waiting));
	expect(api.cancelConnectorSignIn).toHaveBeenCalledWith('user-a', { connector: 'vercel' });
	expect(rejected).not.toHaveBeenCalled();
	await act(async () => {
		cancelling.resolve({ state: 'idle' });
		await cancellation!;
		await installation!;
	});
	expect(rejected).toHaveBeenCalledWith(
		expect.objectContaining({ message: 'Sign-in was cancelled.' })
	);
	expect(signedIn).not.toHaveBeenCalled();
	expect(result.current.status.state).toBe('failed');
});
