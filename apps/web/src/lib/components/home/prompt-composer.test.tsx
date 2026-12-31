import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import type { ModelCatalog } from '$lib/chat/model-catalog';
import PromptComposerTestHarness from './prompt-composer-test-harness';
import type { PromptComposerProps } from './prompt-composer';

const modelCatalog: ModelCatalog = {
	defaultModelId: 'model-one',
	defaultReasoningEffort: 'medium',
	models: [
		{
			id: 'model-one',
			label: 'Model One',
			provider: 'spikonado',
			supportsImages: false,
			contextWindowTokens: 100_000,
			autoHandoffTokenLimit: 80_000,
			reasoningEfforts: ['low', 'medium'],
			defaultReasoningEffort: 'medium',
			serviceTiers: ['standard', 'fast'],
			byokServiceTiers: ['priority'],
			servedBy: ['spikonado']
		},
		{
			id: 'model-two',
			label: 'Model Two',
			provider: 'spikonado',
			supportsImages: false,
			contextWindowTokens: 100_000,
			autoHandoffTokenLimit: 80_000,
			reasoningEfforts: ['high'],
			defaultReasoningEffort: 'high',
			serviceTiers: ['standard'],
			byokServiceTiers: [],
			servedBy: ['spikonado']
		}
	]
};

const skills = [
	{ name: 'kicad', description: 'Author KiCad schematics', disableModelInvocation: false },
	{ name: 'zap', description: 'Zap tooling', disableModelInvocation: true }
];

function composerProps(overrides: Partial<PromptComposerProps> = {}): PromptComposerProps {
	return {
		attachments: [],
		onAttachFiles: vi.fn(),
		onRemoveAttachment: vi.fn(),
		canSend: true,
		submitting: null,
		isRunning: false,
		isWorking: false,
		enabledProviders: ['spikonado'],
		onSubmit: vi.fn(),
		onCancel: vi.fn(),
		...overrides
	};
}

function renderComposer(overrides: Partial<PromptComposerProps> = {}) {
	const props = composerProps(overrides);
	const view = render(<PromptComposerTestHarness composerProps={props} />);
	const composer = document.querySelector<HTMLElement>('[aria-label="Message composer"]');

	if (!composer) throw new Error('Message composer was not rendered');
	const textarea = composer.querySelector<HTMLTextAreaElement>('textarea');

	if (!textarea) throw new Error('Composer textarea was not rendered');

	return {
		props,
		composer,
		textarea,
		rerender: (next: PromptComposerProps) =>
			view.rerender(<PromptComposerTestHarness composerProps={next} />)
	};
}

async function click(target: HTMLElement | null) {
	if (!target) throw new Error('Expected element to click was not rendered');
	await act(async () => {
		target.click();
		await Promise.resolve();
	});
}

async function pressKey(
	target: EventTarget,
	init: { key: string; shiftKey?: boolean; isComposing?: boolean }
) {
	const event = new KeyboardEvent('keydown', {
		key: init.key,
		shiftKey: init.shiftKey ?? false,
		bubbles: true,
		cancelable: true
	});

	if (init.isComposing) {
		Object.defineProperty(event, 'isComposing', { value: true });
	}

	await act(async () => {
		target.dispatchEvent(event);
		await Promise.resolve();
	});

	return event;
}

async function typeInComposer(textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
		setter?.call(textarea, value);
		textarea.setSelectionRange(value.length, value.length);
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		await Promise.resolve();
	});
}

function findButton(text: string) {
	const button = Array.from(document.querySelectorAll('button')).find((candidate) =>
		candidate.textContent?.includes(text)
	);

	if (!button) throw new Error(`Button containing "${text}" was not rendered`);

	return button;
}

describe('PromptComposer submission', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('leaves touchscreen Enter to insert a newline and sends through the button', async () => {
		vi.stubGlobal(
			'matchMedia',
			vi.fn((query) => ({ matches: query === '(pointer: coarse)' }))
		);

		const { props, textarea } = renderComposer({
			modelCatalog,
			selectedModel: 'model-one',
			prompt: 'Hello',
			onPromptChange: vi.fn()
		});

		const event = await pressKey(textarea, { key: 'Enter' });
		expect(event.defaultPrevented).toBe(false);
		await typeInComposer(textarea, 'Hello\nAnother line');
		expect(props.onPromptChange).toHaveBeenCalledWith('Hello\nAnother line');
		expect(textarea.value).toBe('Hello\nAnother line');
		await click(screen.getByRole('button', { name: 'Send message' }));
		expect(props.onSubmit).toHaveBeenCalledOnce();
	});

	it('keeps touchscreen Enter as a newline while skill suggestions are open', async () => {
		vi.stubGlobal(
			'matchMedia',
			vi.fn((query) => ({ matches: query === '(pointer: coarse)' }))
		);

		const { textarea } = renderComposer({
			projectSkills: { workspacePath: '/work', load: async () => skills }
		});

		await typeInComposer(textarea, '$ki');
		await screen.findByRole('option', { name: /kicad/ });
		const event = await pressKey(textarea, { key: 'Enter' });
		expect(event.defaultPrevented).toBe(false);
		await typeInComposer(textarea, '$ki\n');
		expect(textarea.value).toBe('$ki\n');
		await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
	});
});

describe('PromptComposer attachments', () => {
	it('renders attachment status and removes by local id during a run', async () => {
		const { props } = renderComposer({
			isRunning: true,
			attachments: [
				{
					localId: 'ready-1',
					name: 'board.kicad_sch',
					mediaType: 'application/octet-stream',
					size: 2048,
					status: 'ready'
				},
				{
					localId: 'upload-1',
					name: 'photo.png',
					mediaType: 'image/png',
					previewFile: new File(['png'], 'photo.png', { type: 'image/png' }),
					size: 512,
					status: 'uploading'
				},
				{
					localId: 'error-1',
					name: 'notes.txt',
					mediaType: 'text/plain',
					size: 12,
					status: 'error',
					error: 'Upload failed'
				}
			]
		});

		expect(document.querySelector('[aria-label="Attached files"]')).not.toBeNull();
		expect(document.body.textContent).toContain('board.kicad_sch');
		expect(document.body.textContent).toContain('2 KiB');
		expect(document.body.textContent).toContain('Failed');
		expect(document.querySelector('[aria-label="Uploading photo.png"]')).not.toBeNull();
		expect(document.querySelector('img[alt="photo.png"]')?.getAttribute('src')).toMatch(/^blob:/);
		expect(
			document
				.querySelector('[aria-label="Remove notes.txt"]')
				?.closest('li')
				?.getAttribute('title')
		).toBe('Upload failed');

		await click(document.querySelector<HTMLButtonElement>('[aria-label="Remove board.kicad_sch"]'));
		expect(props.onRemoveAttachment).toHaveBeenCalledWith('ready-1');
	});

	it('attaches pasted files during a run when the clipboard has no text', async () => {
		const { props, textarea } = renderComposer({ isRunning: true });
		const file = new File(['png'], 'shot.png', { type: 'image/png' });
		const event = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'clipboardData', {
			value: { files: [file], getData: () => '' }
		});

		act(() => {
			textarea.dispatchEvent(event);
		});

		expect(props.onAttachFiles).toHaveBeenCalledWith([file]);
		expect(event.defaultPrevented).toBe(true);
	});
});

describe('PromptComposer mobile selectors', () => {
	beforeEach(() => {
		vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('resets reasoning for a new model and discards edits on close', async () => {
		const { props } = renderComposer({
			modelCatalog,
			selectedModel: 'model-one',
			selectedReasoningEffort: 'medium',
			onSelectedModelChange: vi.fn()
		});

		await click(screen.getByRole('button', { name: 'Select model' }));
		await click(screen.getByRole('button', { name: 'Fast' }));
		await click(screen.getByRole('button', { name: 'Model Two' }));
		expect(screen.getByRole('button', { name: 'High', pressed: true })).toBeTruthy();
		expect(screen.queryByRole('group', { name: 'Service tier for Model Two' })).toBeNull();
		await click(screen.getByRole('button', { name: 'Model One' }));
		expect(screen.getByRole('button', { name: 'Standard', pressed: true })).toBeTruthy();
		await click(screen.getByRole('button', { name: 'Close model settings' }));
		expect(props.onSelectedModelChange).not.toHaveBeenCalled();
		await click(screen.getByRole('button', { name: 'Select model' }));
		expect(screen.getByRole('button', { name: 'Model One', pressed: true })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Standard', pressed: true })).toBeTruthy();
	});
});

describe('PromptComposer model selection', () => {
	it('shows the model selector with the catalog default once the catalog loads', () => {
		const { props, rerender } = renderComposer();

		expect(screen.queryByRole('button', { name: 'Select model' })).toBeNull();

		rerender({ ...props, modelCatalog: { ...modelCatalog, defaultModelId: 'model-two' } });

		expect(screen.getByRole('button', { name: 'Select model' }).title).toBe('Model Two · High');
	});

	it('uses the fallback model default reasoning', async () => {
		renderComposer({
			modelCatalog: {
				...modelCatalog,
				models: [
					{ ...modelCatalog.models[1], reasoningEfforts: ['low', 'high'] },
					{ ...modelCatalog.models[0], provider: 'openai' }
				]
			},
			selectedModel: 'removed-model',
			selectedReasoningEffort: 'low'
		});

		expect(screen.getByRole('button', { name: 'Select model' }).title).toBe('Model One · Medium');
	});
});

describe('PromptComposer agent questions', () => {
	it('keeps the draft but resets the selected option as questions change', async () => {
		const { props, textarea, rerender } = renderComposer({ isRunning: true });
		const draft = 'Also check the pin assignments';
		await typeInComposer(textarea, draft);

		const pendingQuestion = {
			questionId: 'question-1',
			question: 'Which board should I target?',
			options: [{ id: 'option-a', label: 'Option A' }]
		};

		rerender({ ...props, pendingQuestion });
		expect(textarea.value).toBe(draft);

		await click(findButton('Option A'));
		rerender({ ...props, pendingQuestion: { ...pendingQuestion, questionId: 'question-2' } });
		expect(textarea.value).toBe(draft);
		expect(findButton('Option A').getAttribute('aria-pressed')).toBe('false');

		rerender(props);
		expect(textarea.value).toBe(draft);
	});

	it('shows one question action at a time', async () => {
		const onSelectedQuestionOptionIdChange = vi.fn();
		const onSkipQuestion = vi.fn();

		const actions = () =>
			Array.from(document.querySelectorAll('button'))
				.map((button) => button.getAttribute('aria-label') ?? button.textContent)
				.filter((name) =>
					['Send answer', 'Skip question', 'Stop generation', 'Send message'].includes(name ?? '')
				);

		renderComposer({
			pendingQuestion: {
				questionId: 'question-1',
				question: 'Which board should I target?',
				options: [
					{ id: 'option-a', label: 'Option A' },
					{ id: 'option-b', label: 'Option B' }
				]
			},
			isRunning: true,
			onSelectedQuestionOptionIdChange,
			onSkipQuestion
		});

		expect(actions()).toEqual(['Skip question']);

		await click(findButton('Skip question'));
		expect(onSkipQuestion).toHaveBeenCalled();

		await click(findButton('Option A'));
		expect(onSelectedQuestionOptionIdChange).toHaveBeenCalledWith('option-a');
		expect(actions()).toEqual(['Send answer']);
	});
});
