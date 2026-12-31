use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, anyhow};
use futures::future::BoxFuture;
use rig::completion::Message;
use rig::message::{
    AssistantContent, AssistantMessage, CallId, Origin, Reasoning, Text, ToolCall, ToolFunction,
    ToolName, ToolResult, ToolResultContent, UserContent,
};
use serde::{Deserialize, Serialize};
use sprocket_convex::deserialize_convex_u64;

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CompletionProvider {
    #[default]
    Spikonado,
    Openai,
    Chatgpt,
    Grok,
    Claude,
    #[serde(rename = "opencode-go")]
    OpencodeGo,
    Anthropic,
    Vercel,
    Openrouter,
    Opencode,
    Muse,
    Morph,
    Google,
    Xai,
    Vertex,
    Azure,
    Neon,
}

impl CompletionProvider {
    pub(crate) const ALL: [Self; 17] = [
        Self::Spikonado,
        Self::Openai,
        Self::Chatgpt,
        Self::Grok,
        Self::Claude,
        Self::OpencodeGo,
        Self::Anthropic,
        Self::Vercel,
        Self::Openrouter,
        Self::Opencode,
        Self::Muse,
        Self::Morph,
        Self::Google,
        Self::Xai,
        Self::Vertex,
        Self::Azure,
        Self::Neon,
    ];

    /// The `knownProviders` argument, so Convex leaves out providers this build can't parse.
    pub fn known_providers_arg() -> convex::Value {
        convex::Value::Array(
            Self::ALL
                .iter()
                .map(|provider| provider.as_str().into())
                .collect(),
        )
    }

    pub fn serves(self, route: &ModelRoute) -> bool {
        self.model_id("", route).is_some()
    }

    pub(crate) fn model_id<'a>(self, model: &'a str, route: &'a ModelRoute) -> Option<&'a str> {
        let models_dev_provider = match self {
            Self::Spikonado => return route.served_by_gateway.then_some(model),
            Self::Openai | Self::Chatgpt => return (route.vendor == "openai").then_some(model),
            Self::Xai | Self::Grok => return (route.vendor == "xai").then_some(model),
            Self::Claude => return (route.vendor == "anthropic").then_some(model),
            Self::Muse => return (route.vendor == "meta").then_some(model),
            Self::Anthropic => "anthropic",
            Self::Vercel => "vercel",
            Self::Openrouter => "openrouter",
            Self::Opencode => "opencode",
            Self::OpencodeGo => "opencode-go",
            Self::Morph => "morph",
            Self::Google => "google",
            // Vertex's other models need its OpenAI-compatible endpoint, which Sprocket doesn't call.
            Self::Vertex if matches!(route.vendor.as_str(), "anthropic" | "google") => {
                "google-vertex"
            }
            Self::Vertex => return None,
            // Foundry serves other vendors only through Chat Completions, which Sprocket doesn't call.
            Self::Azure if matches!(route.vendor.as_str(), "openai" | "anthropic") => "azure",
            Self::Azure => return None,
            // Neon serves other vendors only through Chat Completions, which Sprocket doesn't call.
            Self::Neon
                if matches!(
                    route.vendor.as_str(),
                    "openai" | "anthropic" | "xai" | "google"
                ) =>
            {
                "neon"
            }
            Self::Neon => return None,
        };
        let id = route.provider_model_ids.get(models_dev_provider)?;
        // models.dev names Vertex's Claude models `<id>@default`; Vertex takes the bare ID.
        Some(id.strip_suffix("@default").unwrap_or(id))
    }

    pub(crate) fn supports_service_tier(
        self,
        model: &str,
        route: &ModelRoute,
        tier: &str,
        gateway: &[String],
        byok: &[String],
    ) -> bool {
        if !self.serves(route) {
            return false;
        }
        if self == Self::Spikonado {
            return gateway.iter().any(|value| value == tier);
        }
        if tier == "standard" {
            return true;
        }
        if !byok.iter().chain(gateway).any(|value| value == tier) {
            return false;
        }
        match self {
            Self::Openai => matches!(tier, "fast" | "ultrafast"),
            Self::Chatgpt => matches!(tier, "fast" | "ultrafast"),
            Self::Anthropic => {
                tier == "fast" && matches!(model, "claude-fable-5-2" | "claude-opus-5-5")
            }
            _ => false,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Spikonado => "spikonado",
            Self::Openai => "openai",
            Self::Chatgpt => "chatgpt",
            Self::Grok => "grok",
            Self::Claude => "claude",
            Self::OpencodeGo => "opencode-go",
            Self::Anthropic => "anthropic",
            Self::Vercel => "vercel",
            Self::Openrouter => "openrouter",
            Self::Opencode => "opencode",
            Self::Muse => "muse",
            Self::Morph => "morph",
            Self::Google => "google",
            Self::Xai => "xai",
            Self::Vertex => "vertex",
            Self::Azure => "azure",
            Self::Neon => "neon",
        }
    }

    /// Matches `completionProviderLabels` in the web app.
    pub(crate) const fn label(self) -> &'static str {
        match self {
            Self::Spikonado => "Sprocket",
            Self::Openai => "OpenAI API",
            Self::Chatgpt => "ChatGPT Subscription",
            Self::Grok => "Grok Subscription",
            Self::Claude => "Claude Subscription",
            Self::OpencodeGo => "OpenCode Go",
            Self::Anthropic => "Anthropic API",
            Self::Vercel => "Vercel AI Gateway",
            Self::Openrouter => "OpenRouter",
            Self::Opencode => "OpenCode Zen",
            Self::Muse => "Muse Code Subscription",
            Self::Morph => "Morph",
            Self::Google => "Gemini API",
            Self::Xai => "xAI API",
            Self::Vertex => "Google Vertex AI",
            Self::Azure => "Microsoft Azure",
            Self::Neon => "Neon AI Gateway",
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ModelRoute {
    #[serde(rename = "provider")]
    pub vendor: String,
    #[serde(rename = "modelsDevId")]
    pub models_dev_id: Option<String>,
    #[serde(skip)]
    pub provider_model_ids: HashMap<&'static str, String>,
    /// The gateway publishes null `usageWeights` for models only BYOK providers serve.
    #[serde(
        default = "served_by_gateway_default",
        rename = "usageWeights",
        deserialize_with = "deserialize_non_null"
    )]
    pub served_by_gateway: bool,
}

const fn served_by_gateway_default() -> bool {
    true
}

fn deserialize_non_null<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<bool, D::Error> {
    Ok(Option::<serde::de::IgnoredAny>::deserialize(deserializer)?.is_some())
}

pub(crate) fn gateway_api_v1_url(gateway_url: &str) -> String {
    format!("{}/api/v1", gateway_url.trim_end_matches('/'))
}

#[derive(Clone)]
pub struct ChatGptAccess {
    pub connection_id: String,
    pub access_token: String,
    pub expires_at: u64,
}

/// The saved ChatGPT connection can't authorize requests until the user acts: reconnects, waits
/// out a refresh backoff, or starts a new run after switching accounts. Runs report it to the
/// user, never to error tracking.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct ChatGptConnectionUnavailable(pub String);

/// A provider CLI Sprocket drives is missing or too old. The user installs or updates it, so
/// runs report it to the user, never to error tracking.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct CliUnavailable(pub String);

/// The host dropped the ChatGPT session because a token refresh could not finish safely. The
/// user reconnects like for [`ChatGptConnectionUnavailable`], but this one is reported as a fault.
#[derive(Debug, thiserror::Error)]
#[error("ChatGPT refresh could not be completed safely. Reconnect locally in Settings.")]
pub struct ChatGptSessionDisconnected;

pub trait ChatGptCredentials: Send + Sync {
    /// Session generation, not the saved-account selector ID. Switches and reconnects must change it.
    fn connection(&self) -> tokio::sync::watch::Receiver<Option<String>>;

    /// Expiry uses Unix milliseconds.
    fn credential(&self) -> BoxFuture<'_, anyhow::Result<ChatGptAccess>>;

    /// Returns another connected session, excluding session IDs already attempted.
    fn fallback(
        &self,
        _attempted: Vec<String>,
    ) -> BoxFuture<'_, anyhow::Result<Option<Arc<dyn ChatGptCredentials>>>> {
        Box::pin(async { Ok(None) })
    }
}

pub trait CliLocator: Send + Sync {
    /// Finds the user's CLI, or explains how to install or update it.
    fn executable(&self) -> BoxFuture<'_, anyhow::Result<PathBuf>>;
}

#[derive(Clone)]
pub struct GrokAccess {
    pub access_token: String,
    pub expires_at: u64,
}

pub trait GrokCredentials: Send + Sync {
    /// Expiry uses Unix milliseconds.
    fn credential(&self) -> BoxFuture<'_, anyhow::Result<GrokAccess>>;
}

#[derive(Clone)]
pub struct RunAgentRequest {
    /// Required for ChatGPT runs.
    pub chatgpt_credentials: Option<Arc<dyn ChatGptCredentials>>,
    /// Required for Grok subscription runs.
    pub grok_credentials: Option<Arc<dyn GrokCredentials>>,
    pub claude_code: crate::claude_code::ClaudeCode,
    pub muse: crate::muse::Muse,
    pub allow_interaction: bool,
    pub cancellation: sprocket_workspace::WorkspaceCancellation,
    pub deployment_url: String,
    pub gateway: Arc<crate::ModelGateway>,
    /// Signed in as the user. Only submitting the run needs it.
    pub user_convex: sprocket_convex::Client,
    /// Signed out. Everything after submission authenticates with `execution_secret`.
    pub run_convex: sprocket_convex::Client,
    pub execution_secret: String,
    pub submission_id: String,
    pub thread_id: String,
    pub repository_key: Option<String>,
    pub prompt: String,
    pub file_ids: Vec<String>,
    pub selected_model: String,
    pub completion_provider: CompletionProvider,
    pub reasoning_effort: String,
    pub service_tier: String,
    pub workspace_path: String,
    pub installation_id: String,
    pub continuation_of_run_id: Option<String>,
    pub client: Option<String>,
    pub posthog_session_id: Option<String>,
    pub automatic_recovery: bool,
    pub subagent_launcher: Option<crate::subagents::SharedSubagentLauncher>,
    pub service_hub: Option<crate::services::SharedServiceHub>,
    pub transcript_store: Option<Arc<sprocket_transcript::TranscriptStore>>,
    /// One workspace instructions line per ready integration.
    pub integrations: Vec<String>,
    pub ready_integrations: Vec<String>,
    pub available_clis: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRunResponse {
    pub created: bool,
    pub run_id: String,
    pub thread_id: String,
    pub user_id: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub protocol_version: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BearerCredential {
    pub token: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub expires_at: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyCredential {
    pub api_key: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ClaudeCredential {
    pub token: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VertexCredential {
    #[serde(flatten)]
    pub access: BearerCredential,
    pub project_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AzureCredential {
    pub api_key: String,
    /// The Foundry resource name, the `<resource>` in `<resource>.openai.azure.com`.
    pub resource: String,
    pub deployments: Vec<AzureDeployment>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AzureDeployment {
    /// Sprocket's model ID.
    pub model: String,
    pub deployment: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeonCredential {
    pub api_key: String,
    /// The branch's gateway origin, such as `https://<branch-host>`.
    pub base_url: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRunResponse {
    pub claimed: bool,
    #[serde(deserialize_with = "sprocket_convex::deserialize_convex_u64")]
    pub lease_duration_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewClaimResponse {
    pub renewed: bool,
    #[serde(deserialize_with = "sprocket_convex::deserialize_convex_u64")]
    pub lease_duration_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunContextResponse {
    pub run: RunSnapshot,
    #[serde(
        default,
        deserialize_with = "sprocket_transcript::deserialize_remote_prompt"
    )]
    pub pending_prompt: Option<sprocket_transcript::TranscriptPromptBody>,
    #[serde(default, deserialize_with = "deserialize_convex_u64")]
    pub context_tokens: u64,
    #[serde(default)]
    pub provider_handoff: Option<ProviderHandoff>,
    #[serde(default)]
    pub provider_preferences: ProviderPreferences,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub co_author_commits: bool,
    #[serde(default)]
    pub restrict_subagents_to_parent_model: bool,
    pub paid_plan: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPreferences {
    pub enabled_providers: Vec<CompletionProvider>,
}

impl Default for ProviderPreferences {
    fn default() -> Self {
        Self {
            enabled_providers: vec![CompletionProvider::Spikonado],
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[serde(from = "ProviderHandoffWire")]
pub struct ProviderHandoff {
    pub completion_provider: CompletionProvider,
    pub selected_model: String,
    pub reasoning_effort: String,
    pub service_tier: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProviderHandoffWire {
    completion_provider: CompletionProvider,
    selected_model: String,
    reasoning_effort: String,
    #[serde(default)]
    service_tier: Option<String>,
    #[serde(default)]
    fast_mode: bool,
}
impl From<ProviderHandoffWire> for ProviderHandoff {
    fn from(w: ProviderHandoffWire) -> Self {
        Self {
            completion_provider: w.completion_provider,
            selected_model: w.selected_model,
            reasoning_effort: w.reasoning_effort,
            service_tier: w.service_tier.unwrap_or_else(|| legacy_tier(w.fast_mode)),
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBudget {
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub context_window_tokens: u64,
    #[serde(
        rename = "autoCompactTokenLimit",
        deserialize_with = "deserialize_convex_u64"
    )]
    pub auto_handoff_token_limit: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CatalogModelCapabilities {
    pub model_id: String,
    pub label: String,
    pub route: ModelRoute,
    pub context_budget: ContextBudget,
    pub supports_images: bool,
    pub service_tiers: Vec<String>,
    pub byok_service_tiers: Vec<String>,
    pub usage_pricing: UsagePricing,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct UsagePricing {
    pub cache_write_ttl: Option<String>,
    pub direct_api: Option<DirectApiPricing>,
}

/// The provider's own API list prices in USD per million tokens.
#[derive(Clone, Debug, PartialEq)]
pub struct DirectApiPricing {
    pub input: f64,
    pub cache_read: f64,
    /// Keyed by cache lifetime, matching `UsagePricing::cache_write_ttl`.
    pub cache_write: HashMap<String, f64>,
    pub output: f64,
    pub service_tier_multipliers: HashMap<String, f64>,
    pub long_context: Option<LongContextPricing>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LongContextPricing {
    pub threshold_input_tokens: u64,
    pub input_multiplier: f64,
    pub output_multiplier: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHistoryMessage {
    pub role: AgentHistoryRole,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<Origin>,
    pub contents: Vec<AgentHistoryContent>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentHistoryRole {
    System,
    User,
    Assistant,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentHistoryContent {
    Text {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        native_item: Option<serde_json::Value>,
    },
    Reasoning {
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        native_item: Option<serde_json::Value>,
    },
    ToolCall {
        call_id: String,
        name: String,
        arguments: serde_json::Value,
        #[serde(skip_serializing_if = "Option::is_none")]
        native_item: Option<serde_json::Value>,
    },
    ToolResult {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        items: Vec<AgentHistoryToolResultItem>,
        is_error: bool,
    },
    Image {
        image_json: String,
    },
    Audio {
        audio_json: String,
    },
    Video {
        video_json: String,
    },
    Document {
        document_json: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentHistoryToolResultItem {
    Text { text: String },
    Image { image_json: String },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[serde(from = "RunSnapshotWire")]
pub struct RunSnapshot {
    #[serde(rename = "_id")]
    pub id: String,
    pub thread_id: String,
    pub user_id: String,
    pub repository_key: String,
    pub selected_model: String,
    pub completion_provider: CompletionProvider,
    pub reasoning_effort: String,
    pub service_tier: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub started_at: u64,
    #[serde(default)]
    pub continuation_of_run_id: Option<String>,
    #[serde(default)]
    pub parent_thread_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunSnapshotWire {
    #[serde(rename = "_id")]
    id: String,
    thread_id: String,
    user_id: String,
    repository_key: String,
    selected_model: String,
    completion_provider: CompletionProvider,
    reasoning_effort: String,
    #[serde(default)]
    service_tier: Option<String>,
    #[serde(default)]
    fast_mode: bool,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    started_at: u64,
    #[serde(default)]
    continuation_of_run_id: Option<String>,
    #[serde(default)]
    parent_thread_id: Option<String>,
}
impl From<RunSnapshotWire> for RunSnapshot {
    fn from(w: RunSnapshotWire) -> Self {
        Self {
            id: w.id,
            thread_id: w.thread_id,
            user_id: w.user_id,
            repository_key: w.repository_key,
            selected_model: w.selected_model,
            completion_provider: w.completion_provider,
            reasoning_effort: w.reasoning_effort,
            service_tier: w.service_tier.unwrap_or_else(|| legacy_tier(w.fast_mode)),
            started_at: w.started_at,
            continuation_of_run_id: w.continuation_of_run_id,
            parent_thread_id: w.parent_thread_id,
        }
    }
}

pub(crate) fn standard_tier() -> String {
    "standard".to_string()
}
pub(crate) fn standard_tiers() -> Vec<String> {
    vec![standard_tier()]
}

fn legacy_tier(fast: bool) -> String {
    if fast { "fast".into() } else { standard_tier() }
}

impl<'de> Deserialize<'de> for DirectApiPricing {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Pricing {
            input: f64,
            cache_read: f64,
            cache_write: HashMap<String, f64>,
            output: f64,
            service_tier_multipliers: Option<HashMap<String, f64>>,
            #[serde(default)]
            fast_multiplier: Option<f64>,
            #[serde(default)]
            ultrafast_multiplier: Option<f64>,
            long_context: Option<LongContextPricing>,
        }
        let p = Pricing::deserialize(deserializer)?;
        let multipliers = p.service_tier_multipliers.unwrap_or_else(|| {
            let mut legacy = HashMap::new();
            if let Some(fast) = p.fast_multiplier {
                legacy.insert("fast".into(), fast);
            }
            if let Some(ultrafast) = p.ultrafast_multiplier {
                legacy.insert("ultrafast".into(), ultrafast);
            }
            legacy
        });
        Ok(Self {
            input: p.input,
            cache_read: p.cache_read,
            cache_write: p.cache_write,
            output: p.output,
            service_tier_multipliers: multipliers,
            long_context: p.long_context,
        })
    }
}

fn require_non_empty<T>(items: Vec<T>, what: &str) -> anyhow::Result<Vec<T>> {
    if items.is_empty() {
        Err(anyhow!("{what} cannot be empty"))
    } else {
        Ok(items)
    }
}

fn from_json_string<T: for<'de> Deserialize<'de>>(value: &str, what: &str) -> anyhow::Result<T> {
    serde_json::from_str(value).with_context(|| format!("failed to deserialize {what}"))
}

fn with_native_item(
    block: AssistantContent,
    native_item: Option<serde_json::Value>,
) -> AssistantContent {
    match native_item {
        Some(item) => block.with_native(item),
        None => block,
    }
}

#[derive(Clone)]
struct IndexedToolCall {
    name: ToolName,
    call: CallId,
}

impl AgentHistoryContent {
    fn into_user_content(
        self,
        tool_calls: &HashMap<String, IndexedToolCall>,
    ) -> anyhow::Result<UserContent> {
        match self {
            Self::Text { text, .. } => Ok(UserContent::Text(Text::new(text))),
            Self::ToolResult {
                id,
                call_id,
                items,
                is_error,
            } => {
                let indexed = tool_calls
                    .get(&id)
                    .or_else(|| call_id.as_ref().and_then(|call| tool_calls.get(call)))
                    .ok_or_else(|| anyhow!("history tool result has no matching call: {id}"))?;
                Ok(UserContent::ToolResult(ToolResult {
                    call: indexed.call.clone(),
                    name: indexed.name.clone(),
                    is_error,
                    content: require_non_empty(
                        items
                            .into_iter()
                            .map(AgentHistoryToolResultItem::into_tool_result_content)
                            .collect::<anyhow::Result<Vec<_>>>()?,
                        "tool result items",
                    )?,
                }))
            }
            Self::Image { image_json } => Ok(UserContent::Image(from_json_string(
                &image_json,
                "history image",
            )?)),
            Self::Audio { audio_json } => Ok(UserContent::Audio(from_json_string(
                &audio_json,
                "history audio",
            )?)),
            Self::Video { video_json } => Ok(UserContent::Video(from_json_string(
                &video_json,
                "history video",
            )?)),
            Self::Document { document_json } => Ok(UserContent::Document(from_json_string(
                &document_json,
                "history document",
            )?)),
            Self::Reasoning { .. } | Self::ToolCall { .. } => Err(anyhow!(
                "assistant-only history content cannot be converted into user content"
            )),
        }
    }

    fn into_assistant_content(
        self,
        tool_calls: &HashMap<String, IndexedToolCall>,
    ) -> anyhow::Result<AssistantContent> {
        match self {
            Self::Text { text, native_item } => Ok(with_native_item(
                AssistantContent::Text(Text::new(text)),
                native_item,
            )),
            Self::Reasoning {
                summary,
                native_item,
            } => Ok(with_native_item(
                AssistantContent::Reasoning(Reasoning::new(summary)),
                native_item,
            )),
            Self::ToolCall {
                call_id,
                arguments,
                native_item,
                ..
            } => {
                let indexed = tool_calls
                    .get(&call_id)
                    .ok_or_else(|| anyhow!("history tool call is not indexed: {call_id}"))?;
                let call = ToolCall::new(
                    indexed.call.clone(),
                    ToolFunction::new(indexed.name.clone(), arguments),
                );
                Ok(with_native_item(
                    AssistantContent::ToolCall(call),
                    native_item,
                ))
            }
            Self::Image { image_json } => Ok(AssistantContent::Image(from_json_string(
                &image_json,
                "assistant image",
            )?)),
            Self::ToolResult { .. }
            | Self::Audio { .. }
            | Self::Video { .. }
            | Self::Document { .. } => Err(anyhow!(
                "non-assistant history content cannot be converted into assistant content"
            )),
        }
    }
}

impl AgentHistoryToolResultItem {
    fn into_tool_result_content(self) -> anyhow::Result<ToolResultContent> {
        match self {
            Self::Text { text } => Ok(ToolResultContent::Text(Text::new(text))),
            Self::Image { image_json } => Ok(ToolResultContent::Image(from_json_string(
                &image_json,
                "tool result image",
            )?)),
        }
    }
}

fn history_message(
    message: AgentHistoryMessage,
    tool_calls: &HashMap<String, IndexedToolCall>,
) -> anyhow::Result<Message> {
    match message.role {
        AgentHistoryRole::System => {
            let text = message
                .contents
                .into_iter()
                .find_map(|content| match content {
                    AgentHistoryContent::Text { text, .. } => Some(text),
                    _ => None,
                })
                .ok_or_else(|| anyhow!("system history message is missing text content"))?;
            Ok(Message::System { content: text })
        }
        AgentHistoryRole::User => Ok(Message::User {
            content: require_non_empty(
                message
                    .contents
                    .into_iter()
                    .map(|content| content.into_user_content(tool_calls))
                    .collect::<anyhow::Result<Vec<_>>>()?,
                "user history contents",
            )?,
        }),
        AgentHistoryRole::Assistant => Ok(Message::Assistant(
            AssistantMessage::new(require_non_empty(
                message
                    .contents
                    .into_iter()
                    .map(|content| content.into_assistant_content(tool_calls))
                    .collect::<anyhow::Result<Vec<_>>>()?,
                "assistant history contents",
            )?)
            .with_origin(message.origin),
        )),
    }
}

pub(crate) fn deserialize_agent_history(
    history: Vec<AgentHistoryMessage>,
) -> anyhow::Result<Vec<Message>> {
    let mut tool_calls = HashMap::new();
    history
        .into_iter()
        .map(|message| {
            for content in &message.contents {
                if let AgentHistoryContent::ToolCall { call_id, name, .. } = content {
                    tool_calls.insert(
                        call_id.clone(),
                        IndexedToolCall {
                            name: ToolName::new(name.clone())?,
                            call: CallId::from_wire(call_id.clone()),
                        },
                    );
                }
            }
            history_message(message, &tool_calls)
        })
        .collect()
}

pub(crate) fn assign_unidentified_legacy_history_origin(history: &mut [Message], origin: &Origin) {
    for message in history {
        if let Message::Assistant(assistant) = message
            && assistant.origin.is_none()
            && assistant.content.iter().all(|block| match block {
                AssistantContent::Text(_)
                | AssistantContent::ToolCall(_)
                | AssistantContent::Reasoning(_) => block.native_item().is_none_or(|item| {
                    matches!(
                        item.get("type").and_then(serde_json::Value::as_str),
                        Some("message" | "function_call" | "reasoning")
                    )
                }),
                _ => false,
            })
        {
            assistant.origin = Some(origin.clone());
        }
    }
}

#[cfg(test)]
mod tests;
