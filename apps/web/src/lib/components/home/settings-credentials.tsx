import type {
	ChatGptStatus,
	ClaudeCodeStatus,
	GrokStatus,
	LocalApi,
	MuseStatus
} from '$lib/types/sprocket';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import type { ConnectableProvider } from '$lib/chat/providers';
import ApiKeyCard, { type ApiKeyProvider } from './api-key-card';
import AzureCard from './azure-card';
import ChatGptSubscriptionCard from './chatgpt-subscription-card';
import ClaudeSubscriptionCard from './claude-subscription-card';
import GrokSubscriptionCard from './grok-subscription-card';
import MuseSubscriptionCard from './muse-subscription-card';

type ProviderConfigurationChange = {
	provider: ApiKeyProvider | 'claude' | 'azure';
	configured: boolean;
};

export default function SettingsCredentials({
	provider,
	userId,
	localApi,
	apiKeysSaved,
	azureSaved,
	models,
	claudeTokenSaved,
	claudeCodeStatus,
	claudeCodeStatusError,
	museStatus,
	museStatusError,
	grokStatus,
	grokLoading,
	grokStatusError,
	chatGptStatus,
	chatGptLoading,
	chatGptStatusError,
	loading,
	loadError,
	onChatGptStatusChange,
	onClaudeCodeStatusChange,
	onMuseStatusChange,
	onGrokStatusChange,
	onConfigurationChange,
	onProviderConnected,
	onSignOutWarning,
	onProviderRemoved
}: {
	provider: ConnectableProvider;
	userId: string;
	localApi: LocalApi | null;
	apiKeysSaved: Record<ApiKeyProvider, boolean>;
	azureSaved: boolean;
	models: readonly CatalogModel[];
	claudeTokenSaved: boolean;
	claudeCodeStatus: ClaudeCodeStatus | null;
	claudeCodeStatusError: string | null;
	museStatus: MuseStatus | null;
	museStatusError: string | null;
	grokStatus: GrokStatus | null;
	grokLoading: boolean;
	grokStatusError: string | null;
	chatGptStatus: ChatGptStatus | null;
	chatGptLoading: boolean;
	chatGptStatusError: string | null;
	loading: boolean;
	loadError: string | null;
	onChatGptStatusChange: (status: ChatGptStatus) => void;
	onClaudeCodeStatusChange: (status: ClaudeCodeStatus) => void;
	onMuseStatusChange: (status: MuseStatus) => void;
	onGrokStatusChange: (status: GrokStatus) => void;
	onConfigurationChange: (change: ProviderConfigurationChange) => void;
	onProviderConnected: (provider: ConnectableProvider) => void;
	onSignOutWarning: (warning: string | null) => void;
	onProviderRemoved: (provider: ConnectableProvider) => void;
}) {
	function card() {
		switch (provider) {
			case 'chatgpt':
				return (
					<ChatGptSubscriptionCard
						userId={userId}
						localApi={localApi}
						status={chatGptStatus}
						loading={chatGptLoading}
						statusError={chatGptStatusError}
						onStatusChange={onChatGptStatusChange}
						onConnected={() => onProviderConnected(provider)}
						onSignOutWarning={onSignOutWarning}
						onSignedOut={() => onProviderRemoved(provider)}
					/>
				);
			case 'claude':
				return (
					<ClaudeSubscriptionCard
						userId={userId}
						localApi={localApi}
						tokenSaved={claudeTokenSaved}
						loading={loading}
						status={claudeCodeStatus}
						statusError={claudeCodeStatusError}
						onStatusChange={onClaudeCodeStatusChange}
						onTokenSavedChange={(configured) => onConfigurationChange({ provider, configured })}
					/>
				);
			case 'grok':
				return (
					<GrokSubscriptionCard
						userId={userId}
						localApi={localApi}
						status={grokStatus}
						loading={grokLoading}
						statusError={grokStatusError}
						onStatusChange={onGrokStatusChange}
						onConnected={() => onProviderConnected(provider)}
						onSignOutWarning={onSignOutWarning}
						onDisconnected={() => onProviderRemoved(provider)}
					/>
				);
			case 'muse':
				return (
					<MuseSubscriptionCard
						userId={userId}
						localApi={localApi}
						status={museStatus}
						statusError={museStatusError}
						onStatusChange={onMuseStatusChange}
						onConnected={() => onProviderConnected(provider)}
					/>
				);
			case 'azure':
				return (
					<AzureCard
						key={userId}
						configured={azureSaved}
						loading={loading}
						models={models}
						onConfiguredChange={(configured) => onConfigurationChange({ provider, configured })}
					/>
				);
			default:
				return (
					<ApiKeyCard
						key={userId}
						provider={provider}
						configured={apiKeysSaved[provider]}
						loading={loading}
						onConfiguredChange={(configured) => onConfigurationChange({ provider, configured })}
					/>
				);
		}
	}

	return (
		<div className="space-y-4">
			{card()}
			{loadError && (
				<p className="text-destructive text-sm" role="alert">
					{loadError}
				</p>
			)}
		</div>
	);
}
