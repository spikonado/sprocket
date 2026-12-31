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

type PollTargetState = PollTargetDisplay['state'];

const POLL_TARGET_ORDER: Record<PollTargetState, number> = {
	failed: 0,
	changed: 1,
	unchanged: 2,
	waiting: 3
};

const POLL_INLINE_TARGETS = 2;

const POLL_NAME_CLASSES: Record<PollTargetState, string> = {
	failed: '',
	changed: '',
	unchanged: 'text-muted-foreground/60',
	waiting: 'text-muted-foreground/60'
};

const POLL_OUTCOME_CLASSES: Record<PollTargetState, string> = {
	failed: 'text-destructive',
	changed: 'text-foreground',
	unchanged: 'text-muted-foreground',
	waiting: 'text-muted-foreground'
};

function byImportance(targets: PollTargetDisplay[]) {
	return targets.toSorted((a, b) => POLL_TARGET_ORDER[a.state] - POLL_TARGET_ORDER[b.state]);
}

function PollTargetIcon({ kind, className }: { kind: PollTargetKind; className: string }) {
	return createElement(POLL_TARGET_ICONS[kind], { className, 'aria-hidden': true });
}

function PollCommand({ command }: { command: string }) {
	return (
		<span className="font-mono text-[0.92em]">
			<HighlightedCommand command={command} />
		</span>
	);
}

function PollTargetsInline({ targets }: { targets: PollTargetDisplay[] }) {
	const shown = byImportance(targets).slice(0, POLL_INLINE_TARGETS);
	const hidden = targets.length - shown.length;

	return (
		<span className="flex min-w-0 items-start gap-3">
			<span className="flex min-w-0 items-start gap-3 overflow-hidden">
				{shown.map((target, index) => (
					<span
						key={targets.indexOf(target)}
						className={`flex items-start gap-1 ${index === shown.length - 1 ? 'min-w-0' : 'shrink-0'} ${POLL_NAME_CLASSES[target.state]}`}
					>
						<PollTargetIcon kind={target.kind} className="mt-1.5 size-3 shrink-0" />
						<span className="max-w-[28ch] min-w-[6ch] truncate">{target.summary}</span>
						{target.outcome ? (
							<span
								className={`shrink-0 ${target.state === 'failed' ? POLL_OUTCOME_CLASSES.failed : ''}`}
							>
								{target.outcome}
							</span>
						) : null}
					</span>
				))}
			</span>
			{hidden > 0 ? <span className="text-muted-foreground/60 shrink-0">+{hidden}</span> : null}
		</span>
	);
}

function PollTargetsDetail({ targets }: { targets: PollTargetDisplay[] }) {
	return (
		<div data-work-detail className="ml-5 max-h-80 overflow-y-auto">
			<table className="text-xs leading-5">
				<tbody>
					{byImportance(targets).map((target) => (
						<tr key={targets.indexOf(target)} className="align-top">
							<td className="py-0.5 pr-6">
								<div className="flex min-w-0 items-start gap-1.5">
									<PollTargetIcon
										kind={target.kind}
										className="text-muted-foreground mt-1 size-3 shrink-0"
									/>
									<div className="min-w-0">
										<div
											className={`[overflow-wrap:anywhere] whitespace-pre-wrap ${target.state === 'waiting' ? 'text-muted-foreground' : 'text-foreground'}`}
										>
											{target.url ? (
												<a
													href={target.url}
													target="_blank"
													rel="noopener noreferrer"
													className="hover:underline"
												>
													{target.summary}
												</a>
											) : target.kind === 'command' && !target.command ? (
												<PollCommand command={target.summary} />
											) : (
												target.summary
											)}
										</div>
										{target.command ? (
											<div className="[overflow-wrap:anywhere] whitespace-pre-wrap">
												<PollCommand command={target.command} />
											</div>
										) : null}
										{target.detail ? (
											<div className="text-muted-foreground [overflow-wrap:anywhere] whitespace-pre-wrap">
												{target.detail}
											</div>
										) : null}
									</div>
								</div>
							</td>
							<td className={`py-0.5 whitespace-nowrap ${POLL_OUTCOME_CLASSES[target.state]}`}>
								{target.outcome ?? (target.state === 'waiting' ? 'waiting' : null)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function ToolRowIcon({
	name,
	integrationId,
	waiting
}: {
	name: string;
	integrationId?: string;
	waiting?: boolean;
}) {
	if (integrationId) {
		return (
			<span className="mt-1 flex size-3.5 shrink-0 [&>*]:size-full">
				<IntegrationLogo id={integrationId} />
			</span>
		);
	}

	return createElement(toolKindIcon(name), {
		className: `mt-1 size-3.5 shrink-0 ${waiting ? 'motion-safe:animate-pulse' : ''}`,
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
	const targets = row.targets;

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
			<ToolRowIcon
				name={row.name}
				integrationId={mcpServer?.integrationId}
				waiting={targets !== undefined && row.status === 'running'}
			/>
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
