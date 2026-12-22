import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id } from '@convex/_generated/dataModel';
import type { CompletionProvider } from '@convex/lib/validators';
import {
	canSubmitQuestionAnswer,
	type AgentQuestionDetail,
	type AgentQuestionOption
} from '@convex/lib/agentQuestions';
import type { ComposerAttachment } from '$lib/chat/attachments';
import type { MarkdownImageScope } from '$lib/chat/markdown-images';
import { containsDraggedFiles, shouldSubmitComposerFromKeydown } from '$lib/chat/composer';
import { applyPathSelection, getActiveAtMention } from '$lib/chat/at-paths';
import { applySkillSelection, filterSkills, getActiveSkillMention } from '$lib/chat/skill-mentions';
import {
	getCatalogModel,
	modelServiceTiers,
	resolveCatalogModel,
	type CatalogModelId,
	type ModelCatalog
} from '$lib/chat/model-catalog';
import AgentQuestion, { type QuestionConnectorSetup } from '$lib/components/home/agent-question';
import ActiveBrowserSession, {
	type ActiveBrowserSessionProps
} from '$lib/components/home/active-browser-session';
import RunningCommands from '$lib/components/home/running-commands';
import ComposerAttachments from '$lib/components/home/composer-attachments';
import ComposerSkillMenu from '$lib/components/home/composer-skill-menu';
import ComposerPathMenu from '$lib/components/home/composer-path-menu';
import ThreadUsageButton from '$lib/components/home/thread-usage-button';
import { useComposerPaths, type ComposerPathSource } from '$lib/home/composer-paths';
import type { CommandApi } from '$lib/home/running-commands';
import ModelSelector from '$lib/components/model-selector';
import type { SprocketPause } from '$lib/components/provider-tabs';
import type {
	SkillSummary,
	TranscriptScopeRequest,
	WorkspaceSearchEntry
} from '$lib/types/sprocket';

export type PendingAgentQuestion = {
	questionId: string;
	question: string;
	options: AgentQuestionOption[];
	detail?: AgentQuestionDetail;
};

type SkillsLoad = {
	workspacePath: string | null;
	status: 'loading' | 'ready' | 'error';
	skills: SkillSummary[];
};

export type PromptComposerProps = {
	notices?: ReactNode;
	prompt?: string;
	onPromptChange?: (prompt: string) => void;
	attachments: ComposerAttachment[];
	onAttachFiles: (files: File[]) => void;
	onRemoveAttachment: (localId: string) => void;
	modelCatalog?: ModelCatalog;
	enabledProviders: readonly CompletionProvider[];
	recentModelIds?: readonly string[];
	onOpenProviderSettings?: () => void;
	sprocketPause?: SprocketPause | null;
	onModelMenuOpenChange?: (open: boolean) => void;
	selectedModel?: CatalogModelId;
	onSelectedModelChange?: (modelId: CatalogModelId) => void;
	selectedReasoningEffort?: string;
	onSelectedReasoningEffortChange?: (effort: string) => void;
	serviceTier?: string;
	onServiceTierChange?: (tier: string) => void;
	pendingQuestion?: PendingAgentQuestion | null;
	runEnded?: boolean;
	showContinueWorking?: boolean;
	onContinueWorking?: () => void;
	browserSession?: ActiveBrowserSessionProps | null;
	runningCommands?: { api: CommandApi; scope: TranscriptScopeRequest } | null;
	usageThreadId?: Id<'threadRecords'> | null;
	selectedQuestionOptionId?: string | null;
	onSelectedQuestionOptionIdChange?: (optionId: string | null) => void;
	onAnswerQuestion?: (optionId: string) => void;
	questionConnectorSetup?: QuestionConnectorSetup | null;
	questionImageScope?: MarkdownImageScope;
	canSend: boolean;
	restoredDraft?: boolean;
	submitting: 'request' | 'agentLaunch' | null;
	isRunning: boolean;
	isWorking: boolean;
	projectSkills?: {
		workspacePath: string | null;
		load: () => Promise<SkillSummary[]>;
	} | null;
	projectPaths?: ComposerPathSource | null;
	onSubmit: () => void;
	onCancel: () => void;
	onSkipQuestion?: () => void;
};

const COMPOSER_MIN_HEIGHT_PX = 68;

const COMPOSER_MAX_HEIGHT_PX = 160;

const SUPPORTS_FIELD_SIZING = Boolean(globalThis.CSS?.supports('field-sizing', 'content'));

const ATTACH_TOOLTIP_LABEL = 'Attach files';

const COMPOSER_SHELL_CLASS =
	'composer-shell mx-auto w-full max-w-[48rem] rounded-[28px] p-px transition-colors duration-200';

const COMPOSER_INNER_CLASS =
	'composer-inner rounded-[27px] border border-[var(--hairline)] transition-colors duration-200';

export default function PromptComposer({
	notices,
	prompt = '',
	onPromptChange,
	attachments,
	onAttachFiles,
	onRemoveAttachment,
	modelCatalog,
	enabledProviders,
	recentModelIds,
	onOpenProviderSettings,
	sprocketPause,
	onModelMenuOpenChange,
	selectedModel,
	onSelectedModelChange,
	selectedReasoningEffort,
	onSelectedReasoningEffortChange,
	serviceTier = 'standard',
	onServiceTierChange,
	pendingQuestion = null,
	runEnded = false,
	showContinueWorking = false,
	onContinueWorking,
	browserSession = null,
	runningCommands = null,
	usageThreadId = null,
	selectedQuestionOptionId = null,
	onSelectedQuestionOptionIdChange,
	onAnswerQuestion,
	questionConnectorSetup = null,
	questionImageScope,
	canSend,
	restoredDraft = false,
	submitting,
	isRunning,
	isWorking,
	projectSkills = null,
	projectPaths = null,
	onSubmit,
	onCancel,
	onSkipQuestion
}: PromptComposerProps) {
	const continueWorkingVisible = showContinueWorking && Boolean(onContinueWorking);
	const isSubmitting = submitting !== null;

	const selectedCatalogModel =
		modelCatalog && selectedModel ? getCatalogModel(modelCatalog, selectedModel) : undefined;

	const composerTextarea = useRef<HTMLTextAreaElement | null>(null);
	const attachmentInput = useRef<HTMLInputElement | null>(null);
	const [attachTooltip, setAttachTooltip] = useState<{ top: number; left: number } | null>(null);
	const [skillsLoad, setSkillsLoad] = useState<SkillsLoad | null>(null);
	const [skillsDismissed, setSkillsDismissed] = useState(false);
	const [highlightedIndex, setHighlightedIndex] = useState(0);
	const [caretPosition, setCaretPosition] = useState(0);
	const [pathsDismissed, setPathsDismissed] = useState(false);
	const [pathHighlightedIndex, setPathHighlightedIndex] = useState(0);
	const [draggingFiles, setDraggingFiles] = useState(false);
	const [trackedPendingQuestionId, setTrackedPendingQuestionId] = useState<string | null>(null);

	const answeringQuestion = pendingQuestion != null;
	const serviceApproval = pendingQuestion?.detail?.type === 'serviceApproval';
	const composerLocked = (isRunning && !answeringQuestion) || isSubmitting;

	const hasMessageContent = Boolean(prompt.trim()) || attachments.length > 0;

	const canAnswerQuestion =
		!serviceApproval &&
		canSubmitQuestionAnswer({
			selectedOptionId: selectedQuestionOptionId,
			text: prompt,
			hasAttachments: attachments.length > 0
		});

	const canSubmitContent = answeringQuestion ? canAnswerQuestion : hasMessageContent;
	const attachmentsPending = attachments.some((attachment) => attachment.status !== 'ready');
	const canAttachMore = !isSubmitting && !serviceApproval;
	const skillMention = getActiveSkillMention(prompt, caretPosition);
	const skillQuery = skillMention?.query ?? null;
	const skillPrefix = skillMention?.prefix ?? '$';
	const atMention = getActiveAtMention(prompt, caretPosition);
	const atQuery = atMention?.query ?? null;

	const skillsPopupOpen =
		skillQuery !== null && atQuery === null && !skillsDismissed && !serviceApproval;

	const pathsPopupOpen = atQuery !== null && !pathsDismissed && !isSubmitting && !serviceApproval;
	const paths = useComposerPaths(projectPaths, pathsPopupOpen ? atQuery : null);
	const activePathIndex = Math.min(pathHighlightedIndex, Math.max(0, paths.entries.length - 1));
	const popupOpen = skillsPopupOpen || pathsPopupOpen;
	const skillsWorkspacePath = projectSkills?.workspacePath ?? null;
	const projectSkillsLoad = skillsLoad?.workspacePath === skillsWorkspacePath ? skillsLoad : null;
	const skills = projectSkillsLoad?.skills;

	const filteredSkills = useMemo(
		() =>
			skillQuery === null || !skills
				? []
				: filterSkills(
						skillPrefix === '/' ? skills.filter((skill) => skill.disableModelInvocation) : skills,
						skillQuery
					),
		[skillQuery, skillPrefix, skills]
	);

	const activeOptionId =
		pathsPopupOpen && paths.entries[activePathIndex]
			? `composer-path-option-${activePathIndex}`
			: skillsPopupOpen && filteredSkills.length > 0
				? `composer-skill-option-${highlightedIndex}`
				: undefined;

	const syncCaretFromTextarea = useCallback(() => {
		setCaretPosition(composerTextarea.current?.selectionStart ?? prompt.length);
	}, [prompt.length]);

	const syncComposerHeight = useCallback(() => {
		const textarea = composerTextarea.current;

		if (!textarea || SUPPORTS_FIELD_SIZING) {
			return;
		}

		textarea.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;

		const nextHeight = Math.min(
			Math.max(textarea.scrollHeight, COMPOSER_MIN_HEIGHT_PX),
			COMPOSER_MAX_HEIGHT_PX
		);

		textarea.style.height = `${nextHeight}px`;
		textarea.style.overflowY = textarea.scrollHeight > nextHeight ? 'auto' : 'hidden';
	}, []);

	const loadSkills = useCallback(async () => {
		const loading: SkillsLoad = {
			workspacePath: projectSkills?.workspacePath ?? null,
			status: 'loading',
			skills: []
		};

		const settle = (status: 'ready' | 'error', skills: SkillSummary[] = []) =>
			setSkillsLoad((current) => (current === loading ? { ...loading, status, skills } : current));

		setSkillsLoad(loading);

		try {
			settle('ready', projectSkills ? await projectSkills.load() : []);
		} catch {
			settle('error');
		}
	}, [projectSkills]);

	function selectSkill(skill: SkillSummary) {
		const selection = applySkillSelection(prompt, caretPosition, skill);

		if (!selection) {
			return;
		}

		onPromptChange?.(selection.text);
		setCaretPosition(selection.caret);
		setSkillsDismissed(true);
		queueMicrotask(() => {
			const textarea = composerTextarea.current;

			if (!textarea) {
				return;
			}

			textarea.focus();
			textarea.setSelectionRange(selection.caret, selection.caret);
			syncComposerHeight();
		});
	}

	function selectPath(entry: WorkspaceSearchEntry) {
		const selection = applyPathSelection(prompt, caretPosition, entry);

		if (!selection) return;
		onPromptChange?.(selection.text);
		setCaretPosition(selection.caret);
		setPathsDismissed(true);
		queueMicrotask(() => {
			const textarea = composerTextarea.current;

			if (!textarea) return;
			textarea.focus();
			textarea.setSelectionRange(selection.caret, selection.caret);
			syncComposerHeight();
		});
	}

	function handleAttachmentInputChange(event: React.ChangeEvent<HTMLInputElement>) {
		const input = event.currentTarget;
		const files = Array.from(input.files ?? []);
		input.value = '';

		if (files.length > 0) {
			onAttachFiles(files);
		}
	}

	function handleComposerPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
		const files = Array.from(event.clipboardData.files);

		if (files.length === 0 || !canAttachMore) {
			return;
		}

		if (!event.clipboardData.getData('text/plain')) {
			event.preventDefault();
		}

		onAttachFiles(files);
	}

	function handleFileDragEnter(event: React.DragEvent<HTMLDivElement>) {
		if (!containsDraggedFiles(event.dataTransfer)) return;
		event.preventDefault();

		if (canAttachMore) setDraggingFiles(true);
	}

	function handleFileDragOver(event: React.DragEvent<HTMLDivElement>) {
		if (!containsDraggedFiles(event.dataTransfer)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = canAttachMore ? 'copy' : 'none';
	}

	function handleFileDragLeave(event: React.DragEvent<HTMLDivElement>) {
		const composer = event.currentTarget;
		const related = event.relatedTarget;

		if (related instanceof Node && composer.contains(related)) {
			return;
		}

		setDraggingFiles(false);
	}

	function handleFileDrop(event: React.DragEvent<HTMLDivElement>) {
		if (!containsDraggedFiles(event.dataTransfer)) return;
		event.preventDefault();
		setDraggingFiles(false);

		if (!canAttachMore) return;
		const files = Array.from(event.dataTransfer.files);

		if (files.length > 0) {
			onAttachFiles(files);
		}
	}

	function showAttachTooltip(
		event: React.MouseEvent<HTMLButtonElement> | React.FocusEvent<HTMLButtonElement>
	) {
		const target = event.currentTarget;

		if (target.disabled) {
			return;
		}

		const rect = target.getBoundingClientRect();
		setAttachTooltip({
			top: rect.top - 8,
			left: rect.left + rect.width / 2
		});
	}

	function hideAttachTooltip() {
		setAttachTooltip(null);
	}

	function handleComposerKeydown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
		if (event.nativeEvent.isComposing) return;

		if (event.key === 'Enter' && window.matchMedia?.('(pointer: coarse)').matches) return;

		if (pathsPopupOpen) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				const count = paths.entries.length;

				if (count > 0) {
					const delta = event.key === 'ArrowDown' ? 1 : -1;
					setPathHighlightedIndex((activePathIndex + delta + count) % count);
				}

				return;
			}

			if (event.key === 'Escape') {
				event.preventDefault();
				setPathsDismissed(true);

				return;
			}

			if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
				const entry = paths.entries[activePathIndex];

				if (entry) {
					event.preventDefault();
					selectPath(entry);

					return;
				}
			}
		}

		if (skillsPopupOpen) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();

				if (filteredSkills.length === 0) {
					return;
				}

				const delta = event.key === 'ArrowDown' ? 1 : -1;
				setHighlightedIndex(
					(current) => (current + delta + filteredSkills.length) % filteredSkills.length
				);

				return;
			}

			if (event.key === 'Escape') {
				event.preventDefault();
				setSkillsDismissed(true);

				return;
			}

			if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
				const skill = filteredSkills[highlightedIndex];

				if (skill) {
					event.preventDefault();
					selectSkill(skill);

					return;
				}
			}
		}

		if (!canSend || isSubmitting || composerLocked || !canSubmitContent || attachmentsPending) {
			return;
		}

		if (
			!shouldSubmitComposerFromKeydown({
				key: event.key,
				shiftKey: event.shiftKey,
				isComposing: event.nativeEvent.isComposing
			})
		) {
			return;
		}

		event.preventDefault();
		onSubmit();
	}

	function toggleQuestionOption(optionId: string) {
		onSelectedQuestionOptionIdChange?.(selectedQuestionOptionId === optionId ? null : optionId);
	}

	function handleModelChange(modelId: CatalogModelId, effort: string) {
		onSelectedModelChange?.(modelId);
		onSelectedReasoningEffortChange?.(effort);
	}

	useEffect(() => {
		if (!modelCatalog) return;

		const resolvedModel = resolveCatalogModel(modelCatalog, selectedModel);

		if (resolvedModel !== selectedModel) {
			const model = getCatalogModel(modelCatalog, resolvedModel);
			onSelectedModelChange?.(resolvedModel);
			onSelectedReasoningEffortChange?.(
				model?.defaultReasoningEffort ?? modelCatalog.defaultReasoningEffort
			);
		}
	}, [modelCatalog, selectedModel, onSelectedModelChange, onSelectedReasoningEffortChange]);

	useEffect(() => {
		if (!selectedCatalogModel) return;

		if (
			!selectedReasoningEffort ||
			!selectedCatalogModel.reasoningEfforts.includes(selectedReasoningEffort)
		) {
			onSelectedReasoningEffortChange?.(selectedCatalogModel.defaultReasoningEffort);
		}

		if (!modelServiceTiers(selectedCatalogModel).includes(serviceTier)) {
			onServiceTierChange?.('standard');
		}
	}, [
		selectedCatalogModel,
		selectedReasoningEffort,
		onSelectedReasoningEffortChange,
		serviceTier,
		onServiceTierChange
	]);

	useEffect(() => {
		syncComposerHeight();
	}, [prompt, syncComposerHeight]);

	useEffect(() => {
		if (!canAttachMore) setDraggingFiles(false);
	}, [canAttachMore]);

	useEffect(() => {
		const nextId = pendingQuestion?.questionId ?? null;

		if (nextId === trackedPendingQuestionId) return;
		setTrackedPendingQuestionId(nextId);

		if (selectedQuestionOptionId !== null) {
			onSelectedQuestionOptionIdChange?.(null);
		}
	}, [
		pendingQuestion,
		trackedPendingQuestionId,
		selectedQuestionOptionId,
		onSelectedQuestionOptionIdChange
	]);

	useEffect(() => {
		if (skillQuery === null) {
			setSkillsDismissed(false);

			return;
		}

		if (!skillsDismissed && !projectSkillsLoad) void loadSkills();
	}, [skillQuery, skillsDismissed, projectSkillsLoad, loadSkills]);

	useEffect(() => {
		setHighlightedIndex(0);
	}, [filteredSkills]);

	useEffect(() => {
		setPathsDismissed(false);
		setPathHighlightedIndex(0);
	}, [atQuery, atMention?.start, projectPaths]);

	return (
		<>
			<footer className="shrink-0 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
				<div className="mx-auto max-w-336">
					{isWorking ? (
						<div className="mx-auto mb-3 flex w-full max-w-[48rem] items-center px-5" role="status">
							<span className="sr-only">Agent is running</span>
							<img
								src={`${import.meta.env.BASE_URL}logo.svg`}
								alt=""
								className="motion-safe:animate-tornado-wobble size-6 origin-top"
							/>
						</div>
					) : isSubmitting ? (
						<div
							className="text-muted-foreground mx-auto mb-3 flex w-full max-w-[48rem] items-center gap-2 px-5 text-[11px]"
							role="status"
							aria-live="polite"
						>
							<span className="bg-foreground/28 size-1.5 animate-pulse rounded-full"></span>
							<span>{submitting === 'agentLaunch' ? 'Starting agent…' : 'Sending request…'}</span>
						</div>
					) : null}

					{runningCommands && (
						<RunningCommands {...runningCommands} collapseWhen={continueWorkingVisible} />
					)}

					{browserSession && <ActiveBrowserSession {...browserSession} />}

					{continueWorkingVisible ? (
						<div className="mx-auto mb-3 w-full max-w-[48rem] px-4">
							<button
								type="button"
								className="border-border bg-surface/80 text-foreground hover:bg-hover-fill rounded-full border px-3 py-1.5 text-[13px] transition"
								onClick={onContinueWorking}
								disabled={isSubmitting}
							>
								Continue working
							</button>
						</div>
					) : null}

					<div
						className="mx-auto mb-2 max-h-[min(30dvh,16rem)] w-full max-w-[48rem] space-y-2 overflow-y-auto empty:hidden"
						role="region"
						aria-label="Conversation notices"
						tabIndex={0}
					>
						{notices}
					</div>

					<div
						className={COMPOSER_SHELL_CLASS}
						role="group"
						aria-label="Message composer"
						onDragEnter={handleFileDragEnter}
						onDragOver={handleFileDragOver}
						onDragLeave={handleFileDragLeave}
						onDrop={handleFileDrop}
					>
						<div className={`${COMPOSER_INNER_CLASS} relative`}>
							{draggingFiles ? (
								<div
									className="bg-surface/90 border-primary/70 pointer-events-none absolute inset-0 z-30 flex items-center justify-center gap-2 rounded-[27px] border-2 border-dashed backdrop-blur-sm"
									role="status"
									aria-live="polite"
								>
									<Paperclip className="text-primary size-5" aria-hidden="true" />
									<span className="text-foreground text-sm">Drop files to attach</span>
								</div>
							) : null}
							<div className="relative flex min-h-33 flex-col px-4 pt-4 pb-2.5">
								{pendingQuestion ? (
									<AgentQuestion
										key={pendingQuestion.questionId}
										question={pendingQuestion.question}
										options={pendingQuestion.options}
										detail={pendingQuestion.detail}
										runEnded={runEnded}
										selectedOptionId={selectedQuestionOptionId}
										onToggleOption={toggleQuestionOption}
										onAnswer={(optionId) => onAnswerQuestion?.(optionId)}
										connectorSetup={questionConnectorSetup}
										imageScope={questionImageScope}
									/>
								) : null}
								{attachments.length > 0 && !serviceApproval ? (
									<ComposerAttachments
										attachments={attachments}
										disabled={isSubmitting}
										onRemove={onRemoveAttachment}
									/>
								) : null}
								<div className="relative min-h-0 flex-1">
									{pathsPopupOpen ? (
										<ComposerPathMenu
											loadState={paths.loadState}
											entries={paths.entries}
											scanning={paths.scanning}
											highlightedIndex={activePathIndex}
											onRetry={() => {
												paths.retry();
												composerTextarea.current?.focus();
											}}
											onHighlight={setPathHighlightedIndex}
											onSelect={selectPath}
										/>
									) : null}
									{skillsPopupOpen ? (
										<ComposerSkillMenu
											prefix={skillPrefix}
											loadState={projectSkillsLoad?.status ?? 'loading'}
											skills={filteredSkills}
											highlightedIndex={highlightedIndex}
											onRetry={() => void loadSkills()}
											onHighlight={(index) => {
												setHighlightedIndex(index);
											}}
											onSelect={selectSkill}
										/>
									) : null}
									<textarea
										hidden={serviceApproval}
										ref={composerTextarea}
										value={prompt}
										rows={1}
										className="text-foreground placeholder:text-muted-foreground field-sizing-content max-h-40 min-h-17 w-full resize-none overflow-y-auto border-0 bg-transparent px-0 py-0 text-base leading-6 outline-none sm:text-[14px]"
										placeholder={`${answeringQuestion ? 'Add detail or a custom answer' : 'Ask anything'}, use / for commands, @ to tag files/folders, and $ for skills`}
										disabled={isSubmitting}
										role="combobox"
										aria-autocomplete="list"
										aria-haspopup="listbox"
										aria-expanded={popupOpen}
										aria-controls={
											pathsPopupOpen
												? 'composer-paths-listbox'
												: skillsPopupOpen
													? 'composer-skills-listbox'
													: undefined
										}
										aria-activedescendant={activeOptionId}
										autoComplete="off"
										enterKeyHint="enter"
										onKeyDown={handleComposerKeydown}
										onPaste={handleComposerPaste}
										onFocus={syncCaretFromTextarea}
										onChange={(event) => {
											onPromptChange?.(event.target.value);
											syncCaretFromTextarea();
											syncComposerHeight();
										}}
										onKeyUp={syncCaretFromTextarea}
										onClick={syncCaretFromTextarea}
										onSelect={syncCaretFromTextarea}
									/>
								</div>

								<div className="flex min-w-0 items-center justify-between gap-1 overflow-visible pt-2.5 sm:gap-3">
									<div className="-m-1 flex min-w-0 flex-1 items-center gap-1 overflow-visible p-1">
										<input
											ref={attachmentInput}
											type="file"
											className="hidden"
											multiple
											onChange={handleAttachmentInputChange}
										/>
										<button
											type="button"
											className="text-muted-foreground enabled:hover:text-foreground flex size-11 shrink-0 items-center justify-center rounded-lg transition enabled:cursor-pointer disabled:opacity-40 sm:size-9"
											aria-label={ATTACH_TOOLTIP_LABEL}
											data-ph-capture-attribute-action="attach_files"
											disabled={!canAttachMore}
											onMouseEnter={showAttachTooltip}
											onMouseLeave={hideAttachTooltip}
											onFocus={showAttachTooltip}
											onBlur={hideAttachTooltip}
											onClick={() => {
												hideAttachTooltip();
												attachmentInput.current?.click();
											}}
										>
											<Paperclip className="size-4" aria-hidden="true" />
										</button>

										{modelCatalog && selectedModel && selectedReasoningEffort ? (
											<>
												<div className="bg-hover-fill-strong mx-1 hidden h-4 w-px shrink-0 sm:block"></div>

												<ModelSelector
													modelId={selectedModel}
													models={modelCatalog.models}
													featuredModelIds={modelCatalog.featuredModelIds}
													recentModelIds={recentModelIds}
													enabledProviders={enabledProviders}
													onOpenProviderSettings={onOpenProviderSettings}
													sprocketPause={sprocketPause}
													onOpenChange={onModelMenuOpenChange}
													reasoningEffort={selectedReasoningEffort}
													serviceTier={serviceTier}
													disabled={composerLocked || answeringQuestion}
													onSelect={handleModelChange}
													onServiceTierChange={onServiceTierChange}
												/>
											</>
										) : null}
									</div>

									<div className="flex shrink-0 flex-nowrap items-center justify-end gap-2.5">
										{usageThreadId ? (
											<ThreadUsageButton threadId={usageThreadId} modelCatalog={modelCatalog} />
										) : null}
										{answeringQuestion && canAnswerQuestion ? (
											<button
												type="button"
												className="bg-primary/90 text-primary-foreground hover:bg-primary h-11 rounded-full px-4 text-[13px] transition enabled:cursor-pointer disabled:pointer-events-none disabled:opacity-30 sm:h-10"
												onClick={onSubmit}
												disabled={!canSend || isSubmitting || attachmentsPending}
												data-ph-capture-attribute-action="submit_answer"
											>
												Send answer
											</button>
										) : answeringQuestion ? (
											<button
												type="button"
												className="text-muted-foreground enabled:hover:text-foreground enabled:hover:bg-hover-fill h-11 rounded-full border border-[var(--hairline)] px-4 text-[13px] transition enabled:cursor-pointer disabled:opacity-40 sm:h-10"
												data-ph-capture-attribute-action="skip_question"
												disabled={isSubmitting}
												onClick={onSkipQuestion}
											>
												Skip question
											</button>
										) : isRunning ? (
											<button
												type="button"
												className="flex size-11 cursor-pointer items-center justify-center rounded-full bg-rose-500/90 text-white transition-all duration-150 hover:scale-105 hover:bg-rose-500 disabled:pointer-events-none disabled:opacity-60 disabled:hover:scale-100 sm:size-10"
												aria-label="Stop generation"
												data-ph-capture-attribute-action="stop_run"
												title="Stop"
												onClick={onCancel}
											>
												<Square className="size-3.5 fill-current" />
											</button>
										) : (
											<button
												type="button"
												className={`bg-primary/90 text-primary-foreground hover:bg-primary flex h-11 items-center justify-center rounded-full transition-all duration-150 hover:scale-105 enabled:cursor-pointer disabled:pointer-events-none disabled:opacity-30 disabled:hover:scale-100 sm:h-10 ${restoredDraft ? 'px-4 text-[13px]' : 'w-11 sm:w-10'}`}
												onClick={onSubmit}
												disabled={
													!canSend || isSubmitting || !canSubmitContent || attachmentsPending
												}
												aria-label={restoredDraft ? undefined : 'Send message'}
												data-ph-capture-attribute-action="send_message"
											>
												{restoredDraft ? 'Send again' : <ArrowUp className="size-4" />}
											</button>
										)}
									</div>
								</div>
							</div>
						</div>
					</div>
				</div>
			</footer>

			{attachTooltip ? (
				<div
					className="bg-tooltip text-tooltip-foreground ring-border pointer-events-none fixed z-100 -translate-x-1/2 -translate-y-full rounded-md px-2.5 py-1.5 text-[12px] leading-4 whitespace-nowrap shadow-lg ring-1"
					style={{ top: attachTooltip.top, left: attachTooltip.left }}
					role="tooltip"
				>
					{ATTACH_TOOLTIP_LABEL}
				</div>
			) : null}
		</>
	);
}
