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

		const region = screen.getByRole('region', { name: 'Conversation notices' });
		expect(within(region).getAllByRole('alert')).toHaveLength(2);
		expect(within(region).getByRole('status').textContent).toContain(
			'Reconnecting to conversation history'
		);
		expect(within(region).queryByRole('combobox')).toBeNull();

		view.rerender(composer(notices()));
		expect(within(region).queryByRole('alert')).toBeNull();
		expect(within(region).queryByRole('status')).toBeNull();
	});

	it('deduplicates a launch failure and keeps it dismissed until it recurs', () => {
		const view = render(composer(notices({ error: usageLimit, runError: usageLimit })));
		expect(screen.getAllByRole('alert')).toHaveLength(1);
		expect(screen.getByRole('alert').textContent).toContain(usageLimit);

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(screen.queryByRole('alert')).toBeNull();
		view.rerender(composer(notices({ error: usageLimit, runError: usageLimit })));
		expect(screen.queryByRole('alert')).toBeNull();
		view.rerender(composer(notices({ runError: 'Agent stream ended without a final response.' })));
		expect(screen.getByRole('alert').textContent).toContain(
			'Agent stream ended without a final response.'
		);

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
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

	it('distinguishes machine timeouts from provider outages when offering help', () => {
		const openSettings = vi.fn();
		render(
			composer(
				notices({
					error: 'machine registration timed out',
					runError: 'OpenRouter is temporarily unavailable.',
					onOpenProviderSettings: openSettings
				})
			)
		);
		const machine = screen.getByRole('link', { name: 'Troubleshoot' });
		expect(machine.getAttribute('href')).toBe(
			'https://usesprocket.dev/docs/troubleshooting#machine-connection-errors'
		);
		expect(machine.closest('[role="alert"]')?.textContent).toContain(
			'machine registration timed out'
		);
		fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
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
		expect(within(alert).getAllByRole('listitem')).toHaveLength(2);

		const link = within(alert).getByRole('link', {
			name: 'https://platform.openai.com/account/billing'
		});

		expect(link.getAttribute('href')).toBe('https://platform.openai.com/account/billing');
	});
});
