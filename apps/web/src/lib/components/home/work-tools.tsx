import {
	Bot,
	ChevronRight,
	CircleQuestionMark,
	CreditCard,
	GitPullRequest,
	SquareTerminal,
	type LucideIcon
} from 'lucide-react';
import { createElement, memo, use, useEffect, useLayoutEffect, useState } from 'react';
import { isCommandToolKind } from '@convex/lib/commandToolKinds';
import { fileLinkTarget, MarkdownFileLinksContext } from '$lib/chat/markdown-file-links';
import { resolveMcpServer } from '$lib/chat/mcp-display';
import { toolKindIcon } from '$lib/chat/tool-icons';
import { useTranscriptExpanded, type TranscriptStore } from '$lib/home/transcript-store';
import { useTranscriptRunRow } from '$lib/home/transcript-run';
import type { McpToolDisplay, PollTargetDisplay, PollTargetKind } from '$lib/types/sprocket';
import HighlightedCommand from './highlighted-command';
import { IntegrationLogo } from './integration-logo';
import SaveCardButton from './save-card-button';

type Props = { store: TranscriptStore; rowId: string };

export const workRowClass =
	'hover:text-foreground focus-visible:ring-ring/60 flex min-w-0 cursor-pointer items-start gap-1.5 rounded-sm text-left focus-visible:ring-2 focus-visible:outline-none';

const EXPANDING_TOOLS = new Set([
	'ask_question',
	'spawn_subagent',
	'control_subagent',
	'poll',
	'poll_subagent',
	'poll_pr',
	'apply_patch',
	'service_call',
	'service_describe',
	'service_tool_describe'
]);

function expands(name: string) {
	return isCommandToolKind(name) || EXPANDING_TOOLS.has(name);
}

const POLL_TARGET_ICONS: Record<PollTargetKind, LucideIcon> = {
	command: SquareTerminal,
	subagent: Bot,
	pullRequest: GitPullRequest,
	question: CircleQuestionMark,
	checkout: CreditCard
};

const POLL_TARGET_STATE_CLASSES: Record<PollTargetDisplay['state'], string> = {
	waiting: 'text-muted-foreground/70',
	done: '',
	failed: 'text-destructive'
};

function PollTargetIcon({ kind, className }: { kind: PollTargetKind; className: string }) {
	return createElement(POLL_TARGET_ICONS[kind], { className, 'aria-hidden': true });
}

function PollTargetsInline({ targets }: { targets: PollTargetDisplay[] }) {
	return (
		<span className="flex min-w-0 items-start gap-2.5 overflow-hidden">
			{targets.map((target, index) => (
				<span
					key={index}
					className={`flex min-w-0 items-start gap-1 ${POLL_TARGET_STATE_CLASSES[target.state]}`}
				>
					<PollTargetIcon kind={target.kind} className="mt-1.5 size-3 shrink-0" />
					<span className="truncate">{target.summary}</span>
				</span>
			))}
		</span>
	);
}

function PollTargetsDetail({ targets }: { targets: PollTargetDisplay[] }) {
	return (
		<ul
			data-work-detail
			className="bg-muted/50 ml-5 max-h-80 space-y-1 overflow-y-auto rounded-md px-2 py-1.5 text-xs leading-5"
		>
			{targets.map((target, index) => (
				<li
					key={index}
					className={`flex min-w-0 items-start gap-1.5 ${target.state === 'waiting' ? POLL_TARGET_STATE_CLASSES.waiting : 'text-foreground'}`}
				>
					<PollTargetIcon
						kind={target.kind}
						className="text-muted-foreground mt-1 size-3 shrink-0"
					/>
					<span className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">
						{target.kind === 'command' ? (
							<span className="font-mono">
								<HighlightedCommand command={target.summary} />
							</span>
						) : (
							target.summary
						)}
						{target.outcome || target.state === 'waiting' ? (
							<span
								className={
									target.state === 'failed'
										? POLL_TARGET_STATE_CLASSES.failed
										: 'text-muted-foreground'
								}
							>
								{' · '}
								{target.outcome ?? 'waiting'}
							</span>
						) : null}
					</span>
				</li>
			))}
		</ul>
	);
}

function ToolRowIcon({ name, integrationId }: { name: string; integrationId?: string }) {
	if (integrationId) {
		return (
			<span className="mt-1 flex size-3.5 shrink-0 [&>*]:size-full">
				<IntegrationLogo id={integrationId} />
			</span>
		);
	}

	return createElement(toolKindIcon(name), {
		className: 'mt-1 size-3.5 shrink-0',
		'aria-hidden': true
	});
}

function McpToolDetail({ name, mcp }: { name: string; mcp: McpToolDisplay }) {
	const resultLabel =
		name === 'service_describe' || name === 'service_tool_describe' ? 'Tools' : 'Result';

	return (
		<div
			data-work-detail
			className="border-border/70 bg-muted/40 ml-5 overflow-hidden rounded-md border text-xs"
		>
			{mcp.arguments ? (
				<div className="px-2.5 py-2">
					<div className="text-muted-foreground mb-1 text-[11px] font-medium">Arguments</div>
					<pre className="text-foreground max-h-64 overflow-auto font-mono leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">
						{mcp.arguments}
					</pre>
				</div>
			) : null}
			{mcp.result ? (
				<div className={`px-2.5 py-2 ${mcp.arguments ? 'border-border/60 border-t' : ''}`}>
					<div className="text-muted-foreground mb-1 text-[11px] font-medium">{resultLabel}</div>
					<pre className="text-foreground max-h-80 overflow-auto font-mono leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">
						{mcp.result}
					</pre>
				</div>
			) : null}
		</div>
	);
}

const WorkTools = memo(function WorkTools({ store, rowId }: Props) {
	const [expanded, setExpanded] = useTranscriptExpanded(store, rowId);
	const preview = useTranscriptRunRow(store, rowId);

	const needsDetails =
		expanded && preview?.kind === 'tool' && expands(preview.name) && preview.hasMore;

	const row = useTranscriptRunRow(store, rowId, needsDetails);
	const fileLinks = use(MarkdownFileLinksContext);
	const [summaryElement, setSummaryElement] = useState<HTMLSpanElement | null>(null);
	const [truncated, setTruncated] = useState(false);
	const summary = row?.kind === 'tool' ? row.summary : '';

	useEffect(() => {
		if (needsDetails) return store.openItem(rowId);
	}, [needsDetails, store, rowId]);

	useLayoutEffect(() => {
		if (!summaryElement) return;
		const measure = () => setTruncated(summaryElement.scrollWidth > summaryElement.clientWidth);
		measure();

		if (!globalThis.ResizeObserver) return;
		const observer = new ResizeObserver(measure);
		observer.observe(summaryElement);

		return () => observer.disconnect();
	}, [summaryElement, summary]);

	if (row?.kind !== 'tool') return null;

	const expandable = expands(row.name);
	const showsDetail = expandable && expanded;

	const statusClass =
		row.status === 'failed'
			? 'text-destructive'
			: row.status === 'cancelled' || row.status === 'interrupted'
				? 'text-amber-800 dark:text-amber-200'
				: '';

	const mcp = row.mcp;
	const mcpServer = mcp?.server ? resolveMcpServer(mcp.server) : null;
	const hasMcpDetail = Boolean(mcp?.arguments || mcp?.result);
	const targets = row.targets?.length ? row.targets : undefined;

	const hasDetail = mcp
		? expanded || row.hasMore || hasMcpDetail
		: expanded ||
			row.title !== undefined ||
			row.hasMore ||
			truncated ||
			summary.includes('\n') ||
			targets !== undefined;

	const commands = row.commands;

	const detail = commands?.map(({ start, text }, index) => {
		const prev = index > 0 ? commands[index - 1] : undefined;
		const previousEnd = prev ? prev.start + prev.text.length : 0;
		const prefix = summary.slice(previousEnd, start);

		return (
			<span key={index}>
				{prefix}
				<HighlightedCommand command={text} />
			</span>
		);
	});

	const lastCommand = commands?.at(-1);
	const commandEnd = lastCommand ? lastCommand.start + lastCommand.text.length : 0;

	let onClick: (() => void) | undefined;

	if (expandable) {
		if (hasDetail) onClick = () => setExpanded(!expanded);
	} else if (row.action?.kind === 'openFile' && fileLinks) {
		const { name, path, fallbackPath } = row.action;
		const fallbackTarget = fallbackPath ? fileLinkTarget(fallbackPath, fileLinks.roots) : null;
		// A document's fallback is the text the agent still reads, so edits must not reach it.
		const fallback = fallbackTarget ? { ...fallbackTarget, readOnly: true } : undefined;
		const target = fileLinkTarget(path, fileLinks.roots) ?? fallback;

		if (target) {
			onClick = () => fileLinks.open({ ...target, name, fallback });
		}
	}

	const title =
		!onClick && (truncated || row.hasMore) ? `${summary}${row.hasMore ? '…' : ''}` : undefined;

	const isServiceCall = row.name === 'service_call' && mcp !== undefined;
	const isListedTools = row.label === 'Listed Tools';
	const isMcpWithServer = !isServiceCall && mcpServer !== null;

	const content = (
		<>
			<ToolRowIcon name={row.name} integrationId={mcpServer?.integrationId} />
			{isServiceCall ? (
				<>
					{mcpServer ? <span className="shrink-0">{mcpServer.name}</span> : null}
					{mcpServer && mcp.tool ? (
						<span className="text-muted-foreground/50 shrink-0" aria-hidden="true">
							·
						</span>
					) : null}
					{mcp.tool ? (
						<span className="text-foreground/90 shrink-0 font-mono text-[12px]">{mcp.tool}</span>
					) : null}
					{summary ? (
						<span ref={setSummaryElement} className="min-w-0 truncate">
							{summary}
						</span>
					) : null}
				</>
			) : isMcpWithServer ? (
				<>
					{row.label ? <span className="shrink-0">{row.label}:</span> : null}
					<span className="shrink-0">{mcpServer.name}</span>
					{!isListedTools && summary ? (
						<span className="text-muted-foreground/50 shrink-0" aria-hidden="true">
							·
						</span>
					) : null}
					{summary ? (
						<span
							ref={setSummaryElement}
							className={
								isListedTools ? 'min-w-0 truncate' : 'min-w-0 truncate font-mono text-[12px]'
							}
						>
							{summary}
						</span>
					) : null}
				</>
			) : targets ? (
				<>
					{row.label ? <span className="shrink-0">{row.label}</span> : null}
					<PollTargetsInline targets={targets} />
				</>
			) : (
				<>
					{row.label ? (
						<span className="shrink-0">
							{row.label}
							{summary ? ':' : ''}
						</span>
					) : null}
					<span ref={setSummaryElement} className="min-w-0 truncate">
						{row.title ?? summary}
					</span>
				</>
			)}
			{statusClass ? (
				<span className={`shrink-0 ${statusClass}`}>
					({row.status === 'cancelled' ? 'stopped' : row.status})
				</span>
			) : null}
			{mcp && expandable && hasDetail ? (
				<ChevronRight
					className={`text-muted-foreground/60 mt-1 size-3.5 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
					aria-hidden="true"
				/>
			) : null}
		</>
	);

	return (
		<div
			data-tool-kind={row.name}
			className="text-muted-foreground min-w-0 space-y-1.5 text-[13px] leading-6"
		>
			{onClick ? (
				<button
					type="button"
					data-tool-row
					data-work-detail
					title={title}
					className={`${workRowClass} max-w-full`}
					aria-expanded={expandable ? expanded : undefined}
					onClick={onClick}
				>
					{content}
				</button>
			) : row.action?.kind === 'openUrl' ? (
				<a
					data-tool-row
					data-work-detail
					href={row.action.url}
					target="_blank"
					rel="noopener noreferrer"
					title={title}
					className={`${workRowClass} max-w-full`}
				>
					{content}
				</a>
			) : (
				<div
					data-tool-row
					data-work-detail
					title={title}
					className="flex min-w-0 items-start gap-1.5"
				>
					{content}
				</div>
			)}
			{showsDetail && targets ? (
				<PollTargetsDetail targets={targets} />
			) : showsDetail && mcp && hasMcpDetail ? (
				<McpToolDetail name={row.name} mcp={mcp} />
			) : showsDetail && !mcp ? (
				<p
					data-work-detail
					className="bg-muted/50 text-foreground ml-5 max-h-80 overflow-y-auto rounded-md px-2 py-1.5 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap"
				>
					{detail}
					{summary.slice(commandEnd)}
				</p>
			) : null}
			{row.error !== undefined ? (
				<p
					data-work-detail
					className={`pl-5 text-xs leading-5 wrap-break-word whitespace-pre-wrap ${statusClass}`}
					role="status"
				>
					{row.error}
				</p>
			) : null}
			{row.action?.kind === 'saveCard' ? (
				<div data-work-detail className="pl-5">
					<SaveCardButton />
				</div>
			) : null}
		</div>
	);
});

export default WorkTools;
