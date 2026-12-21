import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type { ProviderOrderEntry } from '@convex/lib/providerOrder';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import type { CompletionProvider } from '@convex/lib/validators';
import SettingsProviders from './settings-providers';

function model(id: string, servedBy: CompletionProvider[]): CatalogModel {
	return {
		id,
		label: id,
		provider: 'openai',
		supportsImages: false,
		contextWindowTokens: 1,
		autoHandoffTokenLimit: 1,
		reasoningEfforts: [],
		defaultReasoningEffort: 'medium',
		serviceTiers: [],
		byokServiceTiers: [],
		servedBy
	};
}

async function mount(
	providerOrder: ProviderOrderEntry[],
	renderProviderForm: ComponentProps<typeof SettingsProviders>['renderProviderForm'] = (
		provider,
		{ onConnected }
	) => (
		<button type="button" onClick={onConnected}>
			Connect {provider}
		</button>
	)
) {
	const client = new ConvexTestClient();
	client.registerQuery(api.uiPreferences.getMyProviderOrder, providerOrder);
	client.registerMutation(api.uiPreferences.setProviderOrder, new Promise<null>(() => {}));
	const mutation = vi.spyOn(client, 'mutation');
	await act(async () => {
		render(
			<ConvexTestProvider client={client}>
				<SettingsProviders
					models={[model('a', ['openrouter', 'openai']), model('b', ['openrouter'])]}
					renderProviderForm={renderProviderForm}
				/>
			</ConvexTestProvider>
		);
	});

	return mutation;
}

function providerNames() {
	return within(screen.getByRole('list', { name: 'Provider order' }))
		.getAllByRole('switch')
		.map((toggle) => toggle.getAttribute('aria-label'));
}

it('lists the saved provider order and saves toggles', async () => {
	const order: ProviderOrderEntry[] = [
		{ provider: 'openai', enabled: true },
		{ provider: 'spikonado', enabled: true },
		{ provider: 'muse', enabled: false }
	];

	const mutation = await mount(order);
	expect(providerNames()).toEqual(['OpenAI API', 'Sprocket', 'Muse Code Subscription']);

	await act(async () => {
		fireEvent.click(screen.getByRole('switch', { name: 'OpenAI API' }));
	});

	expect(mutation).toHaveBeenCalledWith(
		expect.anything(),
		{
			providerOrder: order.map((entry) =>
				entry.provider === 'openai' ? { ...entry, enabled: false } : entry
			)
		},
		expect.anything()
	);
	expect(screen.getByRole('switch', { name: 'OpenAI API' }).getAttribute('aria-checked')).toBe(
		'false'
	);
	expect(screen.getByRole('switch', { name: 'Sprocket' })).toHaveProperty('disabled', true);
});

it('searches providers by name, keeps the search across the back link, and closes on connect', async () => {
	await mount([{ provider: 'spikonado', enabled: true }]);
	fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
	const dialog = within(screen.getByRole('dialog', { name: 'Add provider' }));
	fireEvent.change(dialog.getByLabelText('Search providers'), { target: { value: 'router' } });
	expect(dialog.getByRole('region', { name: 'Gateways' })).toBeTruthy();
	expect(dialog.queryByRole('region', { name: 'Lab APIs' })).toBeNull();
	fireEvent.click(dialog.getByRole('button', { name: /OpenRouter.*2 models/ }));
	fireEvent.click(screen.getByRole('button', { name: 'All providers' }));
	expect(screen.getByLabelText('Search providers')).toHaveProperty('value', 'router');

	fireEvent.click(screen.getByRole('button', { name: /OpenRouter/ }));
	fireEvent.click(screen.getByRole('button', { name: 'Connect openrouter' }));
	expect(screen.queryByRole('dialog')).toBeNull();
});

it("opens a listed provider's form from its row, except Sprocket's", async () => {
	const renderProviderForm = vi.fn(() => null);
	await mount(
		[
			{ provider: 'spikonado', enabled: true },
			{ provider: 'chatgpt', enabled: true }
		],
		renderProviderForm
	);

	expect(screen.queryByRole('button', { name: 'Manage Sprocket' })).toBeNull();
	fireEvent.click(screen.getByRole('button', { name: 'Manage ChatGPT Subscription' }));
	expect(screen.getByRole('dialog', { name: 'ChatGPT Subscription' })).toBeTruthy();
	expect(renderProviderForm).toHaveBeenCalledWith('chatgpt', expect.any(Object));
});

it('keeps a reopened form active when an earlier save completes', async () => {
	let completeSave: () => void;

	await mount([{ provider: 'openai', enabled: true }], (_, { onConnected }) => (
		<button
			type="button"
			onClick={() => {
				completeSave = onConnected;
			}}
		>
			Save
		</button>
	));

	fireEvent.click(screen.getByRole('button', { name: 'Manage OpenAI API' }));
	fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	fireEvent.click(screen.getByRole('button', { name: 'All providers' }));
	fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /OpenAI API/ }));
	act(() => completeSave());
	expect(screen.getByRole('dialog', { name: 'OpenAI API' })).toBeTruthy();
});

it('reports a failed order removal and lets a signed-out user retry it', async () => {
	const mutation = await mount(
		[{ provider: 'grok', enabled: true }],
		(_, { onProviderRemoved }) => (
			<button type="button" onClick={() => onProviderRemoved('grok')}>
				Sign out
			</button>
		)
	);

	mutation.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null);
	fireEvent.click(screen.getByRole('button', { name: 'Manage Grok Subscription' }));
	fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
	fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
	expect((await screen.findByRole('alert')).textContent).toContain("Couldn't remove Grok");
	fireEvent.click(screen.getByRole('button', { name: 'Manage Grok Subscription' }));
	fireEvent.click(screen.getByText('Remove from provider order without signing out'));
	expect(mutation).toHaveBeenCalledTimes(2);
	expect(screen.queryByRole('alert')).toBeNull();
});
