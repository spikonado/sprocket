import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	AGENT_DECIDE_OPTION_ID,
	CONNECTED_OPTION_ID,
	type AgentQuestionDetail,
	type AgentQuestionOption
} from '@convex/lib/agentQuestions';
import {
	builtInIntegration,
	hasLocalMcp,
	installsSoftware,
	integrationEnabled,
	parseIntegrationId,
	remoteMcpIntegration,
	type IntegrationPackage,
	type RemoteMcpIntegration
} from '../../../../../../integrations/catalog';
import { BuiltinIntegration, IntegrationInstallAction } from './builtin-integration';
import { primaryButtonClass, useConnectorAction, useOnConnected } from './connector-parts';
import {
	CatalogConnectorSetup,
	RequestedConnectorSetup,
	RemoteConnectorSetup,
	normalizedMcpUrl
} from './mcp-connectors';
import type { ConnectorsApi } from './settings-connectors';
import { useIntegrationBundles } from './use-connectors';

export type QuestionConnectorSetup = { userId: string; localApi: ConnectorsApi | null };

type Props = {
	question: string;
	options: AgentQuestionOption[];
	detail?: AgentQuestionDetail;
	runEnded: boolean;
	selectedOptionId: string | null;
	onToggleOption: (optionId: string) => void;
	onAnswer: (optionId: string) => void;
	connectorSetup: QuestionConnectorSetup | null;
};

export default function AgentQuestion({
	question,
	options,
	detail,
	runEnded,
	selectedOptionId,
	onToggleOption,
	onAnswer,
	connectorSetup
}: Props) {
	const [expanded, setExpanded] = useState(!runEnded);
	const [previousRunEnded, setPreviousRunEnded] = useState(runEnded);

	if (runEnded !== previousRunEnded) {
		setPreviousRunEnded(runEnded);
		setExpanded(!runEnded);
	}

	return (
		<div className="mb-3 max-h-[40dvh] overflow-y-auto" role="group" aria-label="Agent question">
			<div className="text-foreground flex items-start gap-1.5 text-[14px] leading-6">
				<span
					className={`min-w-0 flex-1 ${expanded ? '' : 'cursor-pointer truncate'}`}
					onClick={expanded ? undefined : () => setExpanded(true)}
				>
					{question}
				</span>
				<button
					type="button"
					className="text-muted-foreground hover:text-foreground hover:bg-hover-fill focus-visible:ring-ring mt-0.5 shrink-0 cursor-pointer rounded p-0.5 transition focus-visible:ring-2 focus-visible:outline-none"
					aria-label={expanded ? 'Collapse question' : 'Expand question'}
					aria-expanded={expanded}
					onClick={() => setExpanded((value) => !value)}
				>
					<ChevronRight
						className={`size-4 transition-transform ${expanded ? 'rotate-90' : ''}`}
						aria-hidden="true"
					/>
				</button>
			</div>
			{expanded && detail?.type === 'approval' && <ApprovalDetail detail={detail} />}
			{expanded && detail?.type === 'connector' && (
				<ConnectorRequest
					detail={detail}
					setup={connectorSetup}
					onConnected={() => onAnswer(CONNECTED_OPTION_ID)}
				/>
			)}
			{expanded && detail?.type !== 'connector' ? (
				<ul className="mt-2 flex flex-col gap-1.5" aria-label="Answer options">
					{options.map((option) => {
						const isAgentDecide = option.id === AGENT_DECIDE_OPTION_ID;
						const isSelected = selectedOptionId === option.id;

						return (
							<li key={option.id}>
								<button
									type="button"
									className={`w-full rounded-lg border px-3 py-2 text-left text-[13px] leading-5 transition ${
										isSelected
											? 'border-foreground/40 bg-hover-fill-strong text-foreground'
											: isAgentDecide
												? 'border-border/70 text-muted-foreground/80 hover:text-muted-foreground hover:bg-hover-fill'
												: 'border-border text-muted-foreground hover:text-foreground hover:bg-hover-fill'
									}`}
									aria-pressed={isSelected}
									onClick={() => onToggleOption(option.id)}
								>
									{option.label}
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
		</div>
	);
}

function prettyJson(text: string) {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
}

function ApprovalDetail({
	detail
}: {
	detail: Extract<AgentQuestionDetail, { type: 'approval' }>;
}) {
	return (
		<div className="border-border mt-2 rounded-lg border text-[13px]">
			<p className="text-muted-foreground px-3 pt-2">
				<span className="text-foreground">{detail.connector}</span> ·{' '}
				<span className="text-foreground font-mono">{detail.tool}</span>
			</p>
			<details className="group px-3 py-2">
				<summary className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-1 text-[12px]">
					<ChevronRight
						className="size-3.5 transition-transform group-open:rotate-90"
						aria-hidden="true"
					/>
					Arguments
				</summary>
				<pre className="bg-hover-fill/60 text-foreground mt-2 max-h-48 overflow-auto rounded-md px-3 py-2 font-mono text-[12px] leading-5">
					{prettyJson(detail.arguments)}
				</pre>
			</details>
		</div>
	);
}

function ConnectorRequest({
	detail,
	setup,
	onConnected
}: {
	detail: Extract<AgentQuestionDetail, { type: 'connector' }>;
	setup: QuestionConnectorSetup | null;
	onConnected: () => void;
}) {
	const { connector } = detail;
	const catalog = connector.type === 'known' ? remoteMcpIntegration(connector.id) : undefined;
	const builtin = connector.type === 'known' ? builtInIntegration(connector.id) : undefined;
	const identity = connector.type === 'known' ? parseIntegrationId(connector.id) : null;

	const preferences = useQuery(api.integrations.listMine, {});
	const servers = useQuery(api.mcpServers.listMine, {});
	const setEnabled = useMutation(api.integrations.setEnabled);
	const { pending, error, act } = useConnectorAction<'enable'>('the integration');

	const remote = catalog
		? servers?.find((server) => server.integrationId === catalog.integrationId)
		: connector.type === 'http'
			? servers?.find((server) => server.url === normalizedMcpUrl(connector.url))
			: undefined;

	const preferenceId = remote
		? remote.integrationId
		: connector.type === 'known' && !catalog
			? connector.id
			: null;

	const loaded = preferences !== undefined && servers !== undefined;
	const enabled = loaded && (!preferenceId || integrationEnabled(preferences, preferenceId));

	const connected = enabled && pending === null ? onConnected : undefined;

	const local =
		(identity?.scope === 'custom' && identity.local) ||
		Boolean(builtin && !builtin.installer && hasLocalMcp(builtin));

	useOnConnected(Boolean(setup) && local, connected);

	const openSprocket = (
		<p className="text-muted-foreground text-[13px]">
			Open Sprocket on the computer running this agent to set up the integration.
		</p>
	);

	return (
		<div className="mt-2 space-y-3">
			{setup && preferenceId && loaded && !enabled && (
				<button
					type="button"
					className={primaryButtonClass}
					disabled={pending !== null}
					onClick={() =>
						void act('enable', async () => {
							await setEnabled({ id: preferenceId, enabled: true });
						})
					}
				>
					Enable for your account
				</button>
			)}
			{error && (
				<p role="alert" className="text-destructive text-[12px]">
					{error}
				</p>
			)}
			{!setup ? (
				openSprocket
			) : connector.type !== 'known' ? (
				<RequestedConnectorSetup
					userId={setup.userId}
					localApi={setup.localApi}
					connector={connector}
					onConnected={connected}
				/>
			) : catalog ? (
				<CatalogConnectorRequest
					userId={setup.userId}
					localApi={setup.localApi}
					entry={catalog}
					onConnected={connected}
				/>
			) : identity?.scope === 'custom' && !identity.local ? (
				<RemoteConnectorSetup
					userId={setup.userId}
					localApi={setup.localApi}
					integrationId={connector.id}
					onConnected={connected}
				/>
			) : local ? null : !setup.localApi ? (
				openSprocket
			) : builtin?.installer ? (
				<BuiltinConnectorRequest
					entry={builtin}
					userId={setup.userId}
					localApi={setup.localApi}
					onConnected={connected}
				/>
			) : (
				<p className="text-muted-foreground text-[13px]">
					This version of Sprocket can’t set up “{connector.id}”.
				</p>
			)}
		</div>
	);
}

function CatalogConnectorRequest({
	entry,
	userId,
	localApi,
	onConnected
}: {
	entry: RemoteMcpIntegration;
	userId: string;
	localApi: ConnectorsApi | null;
	onConnected?: () => void;
}) {
	const software = installsSoftware(entry);
	const [setupBusy, setSetupBusy] = useState(software);
	const { bundles, replace } = useIntegrationBundles(userId, software ? localApi : null);
	const bundle = bundles?.find((bundle) => bundle.id === entry.id);

	return (
		<CatalogConnectorSetup
			userId={userId}
			localApi={localApi}
			entry={entry}
			onConnected={
				!software || (bundle?.state === 'installed' && !setupBusy) ? onConnected : undefined
			}
			softwareAction={
				software && (
					<IntegrationInstallAction
						userId={userId}
						localApi={localApi}
						entry={entry}
						bundle={bundle}
						onChange={replace}
						onSetupChange={setSetupBusy}
					/>
				)
			}
		/>
	);
}

function BuiltinConnectorRequest({
	entry,
	userId,
	localApi,
	onConnected
}: {
	entry: IntegrationPackage;
	userId: string;
	localApi: ConnectorsApi;
	onConnected?: () => void;
}) {
	const { bundles, loadError, replace } = useIntegrationBundles(userId, localApi);

	return (
		<BuiltinIntegration
			entry={entry}
			userId={userId}
			localApi={localApi}
			bundle={bundles?.find((bundle) => bundle.id === entry.id)}
			loadError={loadError}
			onChange={replace}
			onConnected={onConnected}
		/>
	);
}
