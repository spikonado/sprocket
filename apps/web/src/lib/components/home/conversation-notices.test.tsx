import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ReactNode } from 'react';
import ConversationNotices from './conversation-notices';
import PromptComposer from './prompt-composer';

const usageLimit =
	"Your ChatGPT subscription's usage limit for connected apps has been reached. Review your limits at https://chatgpt.com/settings/usage, or switch to another provider.";

function notices(props: Partial<ComponentProps<typeof ConversationNotices>> = {}, key?: string) {
	return (
		<ConversationNotices
			key={key}
			error={null}
			runError={null}
			reconnecting={false}
			syncing={false}
			catalogError={false}
			catalogLoading={false}
			onRetryCatalog={vi.fn()}
			{...props}
		/>
	);
}

function composer(children: ReactNode) {
	return (
		<PromptComposer
			notices={children}
			attachments={[]}
			onAttachFiles={vi.fn()}
			onRemoveAttachment={vi.fn()}
			canSend={true}
			submitting={null}
			isRunning={false}
			isWorking={false}
			onSubmit={vi.fn()}
			onCancel={vi.fn()}
		/>
	);
}

describe('Conversation notices', () => {
	it('shows sustained history loading and clears the notice after syncing', () => {
		vi.useFakeTimers();
		const view = render(composer(notices({ syncing: true })));

		try {
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(2_000));
			expect(screen.getByRole('status').textContent).toContain(
				'Loading history. You can send a prompt meanwhile.'
			);
			view.rerender(composer(notices({ syncing: true, reconnecting: true })));
			expect(screen.getAllByRole('status')).toHaveLength(1);
			expect(screen.getByRole('status').textContent).toContain('Reconnecting');
			view.rerender(composer(notices({ syncing: true })));
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(1_999));
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(1));
			expect(screen.getByRole('status').textContent).toContain('Loading history.');
			view.rerender(composer(notices()));
			expect(screen.queryByRole('status')).toBeNull();
		} finally {
			view.unmount();
			vi.useRealTimers();
		}
	});

	it('starts a fresh notice delay for each brief live transcript sync and selected thread', () => {
		vi.useFakeTimers();
		const view = render(composer(notices()));

		try {
			for (let update = 0; update < 4; update += 1) {
				view.rerender(composer(notices({ syncing: true })));
				act(() => vi.advanceTimersByTime(500));
				expect(screen.queryByRole('status')).toBeNull();
				view.rerender(composer(notices()));
				act(() => vi.advanceTimersByTime(2_000));
				expect(screen.queryByRole('status')).toBeNull();
			}

			view.rerender(composer(notices({ syncing: true })));
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(1_999));
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(1));
			expect(screen.getByRole('status').textContent).toContain('Loading history.');
			view.rerender(composer(notices({ syncing: true }, 'other-thread')));
			expect(screen.queryByRole('status')).toBeNull();
			act(() => vi.advanceTimersByTime(2_000));
			expect(screen.getByRole('status').textContent).toContain('Loading history.');
		} finally {
			view.unmount();
			vi.useRealTimers();
		}
	});

	it('keeps distinct failures and reconnection status visible, then clears them on recovery', () => {
		const view = render(
			composer(
				notices({ error: 'Could not send request.', runError: usageLimit, reconnecting: true })
			)
		);

		const group = screen.getByRole('group', { name: 'Message composer' });
		expect(within(group).getAllByRole('alert')).toHaveLength(2);
		expect(within(group).getByRole('status').textContent).toContain(
			'Reconnecting to conversation history'
		);
		expect(within(group).getByRole('combobox')).not.toBeNull();

		view.rerender(composer(notices()));
		expect(within(group).queryByRole('alert')).toBeNull();
		expect(within(group).queryByRole('status')).toBeNull();
	});

	it('deduplicates a launch failure, expands its details, and stays dismissed until it recurs', () => {
		const view = render(composer(notices({ error: usageLimit, runError: usageLimit })));
		expect(screen.getAllByRole('alert')).toHaveLength(1);
		const title = screen.getByRole('button', { name: 'Usage limit reached' });
		expect(screen.getByRole('alert').textContent).not.toContain(usageLimit);
		fireEvent.click(title);
		expect(title.getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByRole('alert').textContent).toContain(usageLimit);

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss Usage limit reached' }));
		expect(screen.queryByRole('alert')).toBeNull();
		view.rerender(composer(notices({ error: usageLimit, runError: usageLimit })));
		expect(screen.queryByRole('alert')).toBeNull();
		view.rerender(composer(notices({ runError: 'Agent stream ended without a final response.' })));
		expect(screen.getByRole('alert').textContent).toContain(
			'Agent stream ended without a final response.'
		);

		fireEvent.click(screen.getByRole('button', { name: /^Dismiss / }));
		view.rerender(composer(notices()));
		view.rerender(composer(notices({ runError: 'Agent stream ended without a final response.' })));
		expect(screen.getAllByRole('alert')).toHaveLength(1);
	});

	it('keeps catalog recovery in the notice and disables retry while loading', () => {
		const retry = vi.fn();
		const view = render(composer(notices({ catalogError: true, onRetryCatalog: retry })));
		fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
		expect(retry).toHaveBeenCalledOnce();

		view.rerender(
			composer(notices({ catalogError: true, catalogLoading: true, onRetryCatalog: retry }))
		);
		expect(screen.getByRole('button', { name: 'Retrying…' })).toHaveProperty('disabled', true);
	});

	it('formats BYOK provider errors with specific titles, clickable links, and provider settings action', () => {
		const openSettings = vi.fn();
		render(
			composer(
				notices({
					runError:
						'OpenAI API: Incorrect API key provided. Update your credentials in Settings > Providers.',
					onOpenProviderSettings: openSettings
				})
			)
		);
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('Authentication failed');
		expect(within(alert).queryByRole('link', { name: 'Learn more' })).toBeNull();
		fireEvent.click(within(alert).getByRole('button', { name: 'Settings' }));
		expect(openSettings).toHaveBeenCalledOnce();
	});

	it('renders multi-provider failures as a structured list and linkifies URLs', () => {
		render(
			composer(
				notices({
					runError:
						'Every provider failed.\nOpenAI API: Review billing at https://platform.openai.com/account/billing.\nAnthropic API: Your credit balance is too low.'
				})
			)
		);
		const alert = screen.getByRole('alert');
		fireEvent.click(within(alert).getByRole('button', { name: 'Every provider failed' }));
		expect(within(alert).getAllByRole('listitem')).toHaveLength(2);

		const link = within(alert).getByRole('link', {
			name: 'https://platform.openai.com/account/billing'
		});

		expect(link.getAttribute('href')).toBe('https://platform.openai.com/account/billing');
		expect(within(alert).getByRole('link', { name: 'Learn more' }).getAttribute('href')).toBe(
			'https://usesprocket.dev/docs/use/models-and-providers#providers'
		);
	});
});
