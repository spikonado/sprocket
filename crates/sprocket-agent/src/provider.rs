mod transcript_sink;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::anyhow;
use futures::StreamExt;
use rig::DynModel;
use rig::agent::{
    AgentBuilder, AgentHook, HookContext, OutcomeAction, OutcomeEvent, StepEventKind,
};
use rig::completion::{Effort, FinishReason, GenerationOptions, Message, Reasoning};
use rig::message::AssistantContent;
use rig::operation::Completion;
use rig::providers::openai;
use rig::streaming::{Item, StreamEvent};
use sprocket_convex::{ConvexErrorCode, convex_error_code};
use sprocket_transcript::LiveCompletionHub;
use sprocket_workspace::{CommandSessionManager, WorkspaceSkill};
use tokio::time::sleep;

use self::transcript_sink::TranscriptSink;
use crate::analytics::{
    GenerationContext, GenerationTracker, HandoffOutcome, HandoffTrigger, RunAnalyticsSummary,
};
use crate::anthropic;
use crate::azure::azure_model;
use crate::chatgpt::ChatGptClient;
use crate::claude_code::ClaudeCode;
use crate::cli_session::{ResumePoint, resume_point};
use crate::context_handoff::{
    ContextHandoffHook, HANDOFF_SUBMITTED, context_summary_text, handoff_prompt,
};
use crate::convex::{ClaimStatus, ContextHandoffWrite, CredentialSource, RuntimeClient};
use crate::gateway::GatewayClient;
use crate::gemini::generate_content_model;
use crate::history::without_reasoning_traces;
use crate::hooks::{AgentPromptHook, ToolCallTracker};
use crate::image_limit::ImageLimit;
use crate::muse::Muse;
use crate::neon::neon_model;
use crate::openai::stateless_responses_model;
use crate::request_compression::ZstdResponsesRequests;
use crate::responses_gateway::{ResponsesGateway, gateway_responses_model, xai_subscription_model};
use crate::secret_redaction::redact_secrets;
use crate::stream_recovery::{StreamRecovery, is_provider_failure};
use crate::tools::{agent_tools, max_yield_ms};
use crate::types::{
    BearerCredential, CatalogModelCapabilities, ChatGptCredentials, CompletionProvider,
    ContextBudget, GrokCredentials, ModelRoute, ProviderHandoff, RunAgentRequest,
    RunContextResponse, UsagePricing, gateway_api_v1_url,
};
use crate::usage::UsageSource;
use crate::vertex::vertex_model;
use crate::workspace_context::{HiddenPrompt, WorkspaceContext};

const AGENT_MAX_TURNS: usize = 1_000;
const MAX_INVALID_TOOL_CALL_RETRIES: usize = 3;

#[derive(Debug, thiserror::Error)]
#[error("Run is no longer active.")]
struct RunNoLongerActive;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ProviderErrorDisposition {
    Cancelled,
    Superseded,
    Failed,
}

fn classify_provider_error(error: &anyhow::Error) -> ProviderErrorDisposition {
    if error.is::<RunNoLongerActive>() {
        return ProviderErrorDisposition::Cancelled;
    }
    match convex_error_code(error) {
        Some(ConvexErrorCode::CompletionStreamSuperseded) => ProviderErrorDisposition::Superseded,
        Some(ConvexErrorCode::RunCancelled | ConvexErrorCode::RunNoLongerActive) => {
            ProviderErrorDisposition::Cancelled
        }
        _ => ProviderErrorDisposition::Failed,
    }
}

fn incomplete_completion_error(reason: Option<&FinishReason>) -> Option<anyhow::Error> {
    match reason {
        Some(FinishReason::Length) => Some(anyhow!(
            "The model response was cut off because it reached its output token limit."
        )),
        Some(FinishReason::ContentFilter) => Some(anyhow!(
            "The model response was blocked by a content filter."
        )),
        Some(FinishReason::Other(reason)) => {
            Some(anyhow!("The model stopped unexpectedly: {reason}"))
        }
        Some(FinishReason::Stop | FinishReason::ToolCalls) | None => None,
        Some(reason) => Some(anyhow!("The model stopped unexpectedly: {reason:?}")),
    }
}

pub(crate) fn user_facing_error(error: anyhow::Error) -> anyhow::Error {
    crate::provider_error::user_facing_error(None, false, error)
}

/// Another provider may succeed where this one failed, unless the request itself was at fault.
fn warrants_fallback(error: &rig::completion::PromptError) -> bool {
    is_provider_failure(error)
        && !crate::provider_error::classify_error(error)
            .is_some_and(|classified| classified.kind.follows_the_request())
}

#[derive(Debug)]
pub(crate) struct ProviderFailures(Vec<(CompletionProvider, anyhow::Error)>);

impl ProviderFailures {
    pub(crate) fn errors(&self) -> impl Iterator<Item = &anyhow::Error> {
        self.0.iter().map(|(_, error)| error)
    }
}

impl std::fmt::Display for ProviderFailures {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Every provider failed.")?;
        // Connected ChatGPT subscriptions often fail the same way, so each line shows once.
        let mut lines = Vec::with_capacity(self.0.len());
        for (provider, error) in &self.0 {
            let label = provider.label();
            let message = error.to_string();
            let line = if message.starts_with(label) {
                message
            } else {
                format!("{label}: {message}")
            };
            if !lines.contains(&line) {
                write!(f, "\n{line}")?;
                lines.push(line);
            }
        }
        Ok(())
    }
}

impl std::error::Error for ProviderFailures {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        let (_, first) = self.0.first()?;
        let first: &(dyn std::error::Error + 'static) = first.as_ref();
        Some(first)
    }
}

pub(crate) fn provider_failures(
    mut failures: Vec<(CompletionProvider, anyhow::Error)>,
) -> anyhow::Error {
    if failures.len() == 1 {
        let (provider, error) = failures.remove(0);
        return crate::provider_error::user_facing_error(Some(provider), true, error);
    }
    ProviderFailures(
        failures
            .into_iter()
            .map(|(provider, error)| {
                (
                    provider,
                    crate::provider_error::user_facing_error(Some(provider), false, error),
                )
            })
            .collect(),
    )
    .into()
}

fn usage_source(
    target: &AgentProvider,
    service_tier: &str,
    pricing: &UsagePricing,
    switch: Option<&ProviderSwitchHandoff>,
) -> UsageSource {
    let (provider, model, tier, pricing) = match switch {
        Some(switch) => (
            switch.handoff.completion_provider,
            &switch.handoff.selected_model,
            switch.handoff.service_tier.as_str(),
            &switch.usage_pricing,
        ),
        None => (
            target.completion_provider,
            &target.model,
            service_tier,
            pricing,
        ),
    };
    UsageSource {
        provider,
        model: model.clone(),
        service_tier: tier.to_string(),
        pricing: pricing.clone(),
    }
}

#[derive(Clone)]
pub(crate) struct LocalClis {
    pub(crate) claude_code: ClaudeCode,
    pub(crate) muse: Muse,
}

pub(crate) struct AgentProvider {
    completion_provider: CompletionProvider,
    fallback_providers: VecDeque<CompletionProvider>,
    gateway_url: String,
    user_id: Option<String>,
    thread_id: String,
    model: String,
    model_route: ModelRoute,
    tier_supported: bool,
    cache_write_ttl: Option<String>,
    chatgpt_client: Option<ChatGptClient>,
    chatgpt_credentials: Option<Arc<dyn ChatGptCredentials>>,
    grok_credentials: Option<Arc<dyn GrokCredentials>>,
    clis: LocalClis,
    cli_resume: Option<ResumePoint>,
    cwd: PathBuf,
    failures: Vec<(CompletionProvider, anyhow::Error)>,
}

#[derive(Default)]
pub(crate) enum ProviderSwitch {
    #[default]
    None,
    Handoff(Box<ProviderSwitchHandoff>),
    WithoutHandoff,
}

pub(crate) struct ProviderSwitchHandoff {
    pub(crate) handoff: ProviderHandoff,
    pub(crate) route: ModelRoute,
    pub(crate) base_instructions: String,
    pub(crate) usage_pricing: UsagePricing,
}

struct PendingProviderSwitch {
    switch: ProviderSwitchHandoff,
    history: Vec<Message>,
    prompt: Message,
}

pub(crate) struct AgentProviderRequest {
    pub(crate) allow_interaction: bool,
    pub(crate) is_child: bool,
    pub(crate) free_plan: bool,
    pub(crate) cancellation: sprocket_workspace::WorkspaceCancellation,
    pub(crate) command_sessions: CommandSessionManager,
    pub(crate) command_cursors: crate::tools::CommandCursors,
    pub(crate) run_id: String,
    pub(crate) claim_id: String,
    pub(crate) user_id: String,
    pub(crate) thread_id: String,
    pub(crate) repository_key: String,
    pub(crate) live: Arc<LiveCompletionHub>,
    pub(crate) prompt: Message,
    pub(crate) base_instructions: String,
    pub(crate) workspace_context: WorkspaceContext,
    pub(crate) begin_prompts: Vec<HiddenPrompt>,
    pub(crate) prior_history: Vec<Message>,
    pub(crate) workspace_root: PathBuf,
    pub(crate) cwd: PathBuf,
    pub(crate) skills: Arc<[WorkspaceSkill]>,
    pub(crate) reasoning_effort: String,
    pub(crate) service_tier: String,
    pub(crate) context_budget: ContextBudget,
    pub(crate) supports_images: bool,
    pub(crate) usage_pricing: UsagePricing,
    pub(crate) transcript_dir: PathBuf,
    pub(crate) artifact_bindings: sprocket_workspace::artifact_bindings::ArtifactBindings,
    pub(crate) context_tokens: u64,
    pub(crate) defer_prompt_for_context_handoff: bool,
    pub(crate) provider_switch: ProviderSwitch,
    pub(crate) gateway_url: String,
    pub(crate) subagent_models: Arc<Vec<crate::catalog::SubagentModelChoice>>,
    pub(crate) subagent_launcher: Option<crate::subagents::SharedSubagentLauncher>,
    pub(crate) service_hub: Option<crate::services::SharedServiceHub>,
    pub(crate) transcript_store: Option<Arc<sprocket_transcript::TranscriptStore>>,
    pub(crate) client: Option<String>,
    pub(crate) posthog_session_id: Option<String>,
}

impl AgentProviderRequest {
    pub(crate) fn offers_questions(&self) -> bool {
        self.allow_interaction || self.is_child
    }
}

pub(crate) enum AgentProviderResult {
    Completed,
    Cancelled,
    Superseded { error: anyhow::Error },
    Failed { error: anyhow::Error },
}

pub(crate) struct AgentProviderOutcome {
    pub(crate) result: AgentProviderResult,
    pub(crate) analytics_summary: Option<RunAnalyticsSummary>,
}

fn run_credentials(runtime: &RuntimeClient, run_id: &str, claim_id: &str) -> CredentialSource {
    CredentialSource::Run {
        runtime: runtime.clone(),
        run_id: run_id.to_string(),
        claim_id: claim_id.to_string(),
    }
}

impl AgentProvider {
    pub(crate) fn for_thread_title(
        provider: CompletionProvider,
        enabled_providers: &[CompletionProvider],
        service_tier: &str,
        model: &crate::catalog::CatalogModel,
        gateway_url: String,
        session_id: String,
        providers: crate::ThreadTitleProviders,
    ) -> Self {
        Self {
            completion_provider: provider,
            fallback_providers: enabled_providers
                .iter()
                .copied()
                .filter(|fallback| {
                    *fallback != provider && model.supports_tier(*fallback, service_tier)
                })
                .collect(),
            gateway_url,
            user_id: None,
            thread_id: session_id,
            model: model.id.clone(),
            model_route: model.route.clone(),
            tier_supported: true,
            cache_write_ttl: None,
            chatgpt_client: None,
            chatgpt_credentials: providers.chatgpt_credentials,
            grok_credentials: providers.grok_credentials,
            clis: LocalClis {
                claude_code: providers.claude_code,
                muse: providers.muse,
            },
            cli_resume: None,
            cwd: providers.cwd,
            failures: Vec::new(),
        }
    }

    pub(crate) fn default_for_run(
        context: &RunContextResponse,
        capabilities: &CatalogModelCapabilities,
        gateway_url: &str,
        request: &RunAgentRequest,
        chatgpt_client: Option<ChatGptClient>,
        cwd: PathBuf,
    ) -> Self {
        let completion_provider = context.run.completion_provider;
        let fallback_providers = context
            .provider_preferences
            .enabled_providers
            .iter()
            .copied()
            .filter(|provider| {
                *provider != completion_provider
                    && provider.supports_service_tier(
                        &capabilities.model_id,
                        &capabilities.route,
                        &context.run.service_tier,
                        &capabilities.service_tiers,
                        &capabilities.byok_service_tiers,
                    )
            })
            .collect();
        Self {
            completion_provider,
            fallback_providers,
            gateway_url: gateway_url.to_string(),
            user_id: Some(context.run.user_id.clone()),
            thread_id: context.run.thread_id.clone(),
            model: capabilities.model_id.clone(),
            model_route: capabilities.route.clone(),
            tier_supported: completion_provider.supports_service_tier(
                &capabilities.model_id,
                &capabilities.route,
                &context.run.service_tier,
                &capabilities.service_tiers,
                &capabilities.byok_service_tiers,
            ),
            cache_write_ttl: capabilities.usage_pricing.cache_write_ttl.clone(),
            chatgpt_client,
            chatgpt_credentials: request.chatgpt_credentials.clone(),
            grok_credentials: request.grok_credentials.clone(),
            clis: LocalClis {
                claude_code: request.claude_code.clone(),
                muse: request.muse.clone(),
            },
            cli_resume: None,
            cwd,
            failures: Vec::new(),
        }
    }

    pub(crate) async fn run(
        mut self,
        runtime: RuntimeClient,
        mut request: AgentProviderRequest,
    ) -> AgentProviderOutcome {
        self.cli_resume = resume_point(&request.prior_history);
        let mut omit_prior_reasoning = false;
        let switch = match std::mem::take(&mut request.provider_switch) {
            ProviderSwitch::Handoff(switch) => {
                let switch = *switch;
                match self
                    .handoff_model(
                        &runtime,
                        &request.run_id,
                        &request.claim_id,
                        &request.base_instructions,
                        &switch,
                    )
                    .await
                {
                    Ok(model) => Some((model, switch)),
                    Err(error) => {
                        tracing::warn!(
                            "provider switch context handoff failed ({error:#}); continuing on the selected provider without it"
                        );
                        omit_prior_reasoning = true;
                        None
                    }
                }
            }
            ProviderSwitch::WithoutHandoff => {
                omit_prior_reasoning = true;
                None
            }
            ProviderSwitch::None => None,
        };
        let (model, switch) = match switch {
            Some((model, switch)) => (model, Some(switch)),
            None => {
                let provider = self.completion_provider;
                match self
                    .start_model(
                        &runtime,
                        &request.run_id,
                        &request.claim_id,
                        &request.base_instructions,
                    )
                    .await
                {
                    Ok(model) => {
                        let fell_back = self.completion_provider != provider;
                        omit_prior_reasoning |= fell_back;
                        (model, None)
                    }
                    Err(error) => {
                        return AgentProviderOutcome {
                            result: AgentProviderResult::Failed {
                                error: user_facing_error(error),
                            },
                            analytics_summary: None,
                        };
                    }
                }
            }
        };
        self.cli_resume = None;
        let mut outcome = Box::pin(run_with_completion_model(
            model,
            runtime,
            request,
            self,
            switch,
            omit_prior_reasoning,
        ))
        .await;
        outcome.result = match outcome.result {
            AgentProviderResult::Failed { error } => AgentProviderResult::Failed {
                error: user_facing_error(error),
            },
            result => result,
        };
        outcome
    }

    async fn handoff_model(
        &mut self,
        runtime: &RuntimeClient,
        run_id: &str,
        claim_id: &str,
        base_instructions: &str,
        switch: &ProviderSwitchHandoff,
    ) -> anyhow::Result<DynModel<Completion>> {
        let mut source = Self {
            completion_provider: switch.handoff.completion_provider,
            fallback_providers: VecDeque::new(),
            gateway_url: self.gateway_url.clone(),
            user_id: self.user_id.clone(),
            thread_id: self.thread_id.clone(),
            model: switch.handoff.selected_model.clone(),
            model_route: switch.route.clone(),
            tier_supported: true,
            cache_write_ttl: switch.usage_pricing.cache_write_ttl.clone(),
            chatgpt_client: self.chatgpt_client.clone(),
            chatgpt_credentials: self.chatgpt_credentials.clone(),
            grok_credentials: self.grok_credentials.clone(),
            clis: self.clis.clone(),
            cli_resume: self.cli_resume.clone(),
            cwd: self.cwd.clone(),
            failures: Vec::new(),
        };
        let credentials = run_credentials(runtime, run_id, claim_id);
        let model = source
            .completion_model(&credentials, &switch.base_instructions)
            .await?;
        if self.completion_provider.serves(&self.model_route) {
            self.completion_model(&credentials, base_instructions)
                .await?;
        }
        Ok(model)
    }

    async fn start_model(
        &mut self,
        runtime: &RuntimeClient,
        run_id: &str,
        claim_id: &str,
        base_instructions: &str,
    ) -> anyhow::Result<DynModel<Completion>> {
        let credentials = run_credentials(runtime, run_id, claim_id);
        loop {
            let error = if self.tier_supported && self.completion_provider.serves(&self.model_route)
            {
                match self.completion_model(&credentials, base_instructions).await {
                    Ok(model) => return Ok(model),
                    Err(error) => error,
                }
            } else {
                anyhow!(
                    "{} does not serve {} at the requested service tier",
                    self.completion_provider.as_str(),
                    self.model
                )
            };
            if !self.fall_back(runtime, run_id, claim_id, error).await? {
                return Err(provider_failures(std::mem::take(&mut self.failures)));
            }
        }
    }

    async fn fall_back(
        &mut self,
        runtime: &RuntimeClient,
        run_id: &str,
        claim_id: &str,
        error: anyhow::Error,
    ) -> anyhow::Result<bool> {
        let previous = self.completion_provider;
        if !self.next_provider(&format!("run {run_id}"), error).await {
            return Ok(false);
        }
        if self.completion_provider != previous
            && runtime
                .fall_back_to_provider(run_id, claim_id, self.completion_provider)
                .await?
                == ClaimStatus::Lost
        {
            return Err(RunNoLongerActive.into());
        }
        Ok(true)
    }

    async fn next_chatgpt_subscription(
        &mut self,
        label: &str,
        error: &(dyn std::fmt::Display + Sync),
    ) -> bool {
        let Some(client) = &self.chatgpt_client else {
            return false;
        };
        match client.fall_back().await {
            Ok(Some(next)) => {
                tracing::warn!(
                    "ChatGPT failed for {label} ({error:#}); trying another connected subscription"
                );
                self.chatgpt_client = Some(next);
                true
            }
            Ok(None) => false,
            // The original failure is the one to report; this only means no other account.
            Err(fallback_error) => {
                tracing::warn!(
                    "ChatGPT subscription fallback unavailable for {label}: {fallback_error:#}"
                );
                false
            }
        }
    }

    /// Moves to another connected ChatGPT subscription, then to the next enabled provider.
    async fn next_provider(&mut self, label: &str, error: anyhow::Error) -> bool {
        let failed = self.completion_provider;
        if failed == CompletionProvider::Chatgpt
            && self.next_chatgpt_subscription(label, &error).await
        {
            self.failures.push((failed, error));
            return true;
        }
        let next = self.fallback_providers.pop_front();
        if let Some(next) = next {
            tracing::warn!(
                "{} failed for {label} ({error:#}); falling back to {}",
                failed.as_str(),
                next.as_str()
            );
        }
        self.failures.push((failed, error));
        let Some(next) = next else {
            return false;
        };
        self.completion_provider = next;
        self.tier_supported = true;
        true
    }

    /// Answers one prompt without tools, falling back across providers like runs do.
    /// It streams because subscription and CLI providers only stream.
    pub(crate) async fn stream_text(
        &mut self,
        credentials: &CredentialSource,
        instructions: &str,
        prompt: &str,
        reasoning_effort: &str,
        service_tier: &str,
        label: &str,
    ) -> anyhow::Result<String> {
        loop {
            let error = match self.completion_model(credentials, instructions).await {
                Ok(model) => {
                    let agent = AgentBuilder::new(model).build();
                    let mut stream = agent
                        .prompt(Message::user(prompt))
                        .options(generation_options(reasoning_effort)?)
                        .merge_additional_params(service_tier_params(
                            self.completion_provider,
                            service_tier,
                        ))
                        .stream();
                    let mut output = None;
                    let mut failure = None;
                    while let Some(item) = stream.next().await {
                        match item {
                            Ok(rig::agent::MultiTurnStreamItem::FinalResponse(response)) => {
                                output = Some(response.output().to_owned());
                            }
                            Ok(_) => {}
                            Err(error) => {
                                failure = Some(error);
                                break;
                            }
                        }
                    }
                    match failure {
                        None => {
                            return output.ok_or_else(|| {
                                anyhow!("The model's stream ended without a response.")
                            });
                        }
                        Some(error) if warrants_fallback(&error) => anyhow!(error),
                        Some(error) => return Err(user_facing_error(error.into())),
                    }
                }
                Err(error) => error,
            };
            if !self.next_provider(label, error).await {
                return Err(provider_failures(std::mem::take(&mut self.failures)));
            }
        }
    }

    pub(crate) async fn completion_model(
        &mut self,
        credentials: &CredentialSource,
        base_instructions: &str,
    ) -> anyhow::Result<DynModel<Completion>> {
        let provider = self.completion_provider;
        let model = provider
            .model_id(&self.model, &self.model_route)
            .ok_or_else(|| anyhow!("{} does not serve {}", provider.as_str(), self.model))?;
        match provider {
            CompletionProvider::Spikonado => {
                let credential = credentials.gateway().await?;
                let completion_client =
                    GatewayClient::new(gateway_api_v1_url(&self.gateway_url), credential, {
                        let credentials = credentials.clone();
                        move || {
                            let credentials = credentials.clone();
                            async move { credentials.gateway().await }
                        }
                    });
                Ok(completion_client.completion_model(
                    model,
                    base_instructions,
                    self.user_id.as_deref(),
                ))
            }
            CompletionProvider::Openai => {
                let credential = credentials.api_key(provider).await?;
                Ok(stateless_responses_model(
                    openai::OpenAIConfig::new(credential.api_key)
                        .with_instructions(base_instructions)
                        .connect(rig::rig_reqwest::shared().with_middleware(ZstdResponsesRequests)),
                    model,
                ))
            }
            CompletionProvider::Anthropic => {
                let credential = credentials.api_key(provider).await?;
                Ok(anthropic::messages_model(
                    rig::providers::anthropic::AnthropicConfig::new(credential.api_key)
                        .completion(model),
                    base_instructions,
                    self.cache_write_ttl.as_deref(),
                ))
            }
            CompletionProvider::Google => {
                let credential = credentials.api_key(provider).await?;
                Ok(generate_content_model(
                    credential.api_key,
                    model,
                    base_instructions,
                ))
            }
            CompletionProvider::Vertex => {
                let credential = credentials.vertex().await?;
                let credentials = credentials.clone();
                vertex_model(
                    credential,
                    move || {
                        let credentials = credentials.clone();
                        async move { Ok(credentials.vertex().await?.access) }
                    },
                    &self.model_route.vendor,
                    model,
                    base_instructions,
                    self.cache_write_ttl.as_deref(),
                )
            }
            CompletionProvider::Azure => azure_model(
                credentials.azure().await?,
                &self.model_route.vendor,
                &self.model,
                model,
                base_instructions,
                self.cache_write_ttl.as_deref(),
            ),
            CompletionProvider::Neon => neon_model(
                credentials.neon().await?,
                &self.model_route.vendor,
                &self.model,
                model,
                base_instructions,
                self.cache_write_ttl.as_deref(),
            ),
            CompletionProvider::Vercel
            | CompletionProvider::Openrouter
            | CompletionProvider::Opencode
            | CompletionProvider::OpencodeGo
            | CompletionProvider::Morph
            | CompletionProvider::Xai => {
                let credential = credentials.api_key(provider).await?;
                let gateway = match provider {
                    CompletionProvider::Vercel => ResponsesGateway::Vercel,
                    CompletionProvider::Opencode => ResponsesGateway::Opencode,
                    CompletionProvider::OpencodeGo => ResponsesGateway::OpencodeGo,
                    CompletionProvider::Morph => ResponsesGateway::Morph,
                    CompletionProvider::Xai => ResponsesGateway::Xai,
                    _ => ResponsesGateway::Openrouter,
                };
                gateway_responses_model(
                    gateway,
                    credential.api_key,
                    model,
                    self.model_route.vendor == "anthropic",
                    self.cache_write_ttl.as_deref(),
                    base_instructions,
                    &self.thread_id,
                )
            }
            CompletionProvider::Grok => {
                let credentials = self.grok_credentials.as_ref().ok_or_else(|| {
                    anyhow!("Grok runs require the local Grok credential service.")
                })?;
                let credentials = Arc::clone(credentials);
                let access = credentials.credential().await?;
                let completion_client = GatewayClient::without_zstd(
                    ResponsesGateway::Xai.base_url().to_string(),
                    BearerCredential {
                        token: access.access_token,
                        expires_at: access.expires_at,
                    },
                    {
                        let credentials = Arc::clone(&credentials);
                        move || {
                            let credentials = Arc::clone(&credentials);
                            async move {
                                let access = credentials.credential().await?;
                                Ok(BearerCredential {
                                    token: access.access_token,
                                    expires_at: access.expires_at,
                                })
                            }
                        }
                    },
                );
                xai_subscription_model(
                    completion_client.http(),
                    model,
                    base_instructions,
                    &self.thread_id,
                )
            }
            CompletionProvider::Chatgpt => {
                if self.chatgpt_client.is_none() {
                    let credentials = self.chatgpt_credentials.as_ref().ok_or_else(|| {
                        anyhow!("ChatGPT runs require the local ChatGPT credential service.")
                    })?;
                    self.chatgpt_client =
                        Some(ChatGptClient::connect(Arc::clone(credentials)).await?);
                }
                let completion_client = self.chatgpt_client.as_ref().expect("initialized above");
                Ok(completion_client.completion_model(model, base_instructions, &self.thread_id))
            }
            CompletionProvider::Claude => {
                let credential = credentials.claude().await?;
                self.clis
                    .claude_code
                    .completion_model(
                        credential.token,
                        model,
                        base_instructions,
                        &self.cwd,
                        self.cli_resume.clone(),
                    )
                    .await
            }
            CompletionProvider::Muse => {
                self.clis
                    .muse
                    .completion_model(model, base_instructions, &self.cwd, self.cli_resume.clone())
                    .await
            }
        }
    }
}

pub(crate) fn generation_options(reasoning_effort: &str) -> anyhow::Result<GenerationOptions> {
    let reasoning = if reasoning_effort == "none" {
        Reasoning::Off
    } else {
        serde_json::from_value::<Effort>(serde_json::Value::String(reasoning_effort.to_string()))
            .map(Reasoning::from)
            .map_err(|error| anyhow!("invalid reasoning effort: {error}"))?
    };
    Ok(GenerationOptions::default().reasoning(reasoning))
}

// Tier names differ per provider, so they bypass Rig's portable tiers.
pub(crate) fn service_tier_params(
    provider: CompletionProvider,
    service_tier: &str,
) -> serde_json::Map<String, serde_json::Value> {
    let entry = match (provider, service_tier) {
        (CompletionProvider::Spikonado, "standard") => Some(("service_tier", "default")),
        (CompletionProvider::Spikonado, tier) => Some(("service_tier", tier)),
        (CompletionProvider::Openai | CompletionProvider::Chatgpt, "standard") => {
            Some(("service_tier", "default"))
        }
        (CompletionProvider::Openai | CompletionProvider::Chatgpt, "fast") => {
            Some(("service_tier", "priority"))
        }
        (CompletionProvider::Openai | CompletionProvider::Chatgpt, "ultrafast") => {
            Some(("service_tier", "ultrafast"))
        }
        (CompletionProvider::Anthropic, "fast") => Some(("speed", "fast")),
        _ => None,
    };
    entry
        .map(|(key, value)| serde_json::Map::from_iter([(key.to_string(), value.into())]))
        .unwrap_or_default()
}

/// Sets GPT's cache lifetime so every provider writes the catalog's TTL.
/// The Spikonado gateway sets it from its own catalog.
pub(crate) fn prompt_cache_params(
    provider: CompletionProvider,
    vendor: &str,
    cache_write_ttl: Option<&str>,
) -> Option<(String, serde_json::Value)> {
    if vendor != "openai" || provider == CompletionProvider::Spikonado {
        return None;
    }
    Some((
        "prompt_cache_options".to_string(),
        serde_json::json!({ "ttl": cache_write_ttl? }),
    ))
}

pub(crate) fn native_web_search_params(
    provider: CompletionProvider,
    vendor: &str,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    use CompletionProvider::*;
    let tool = match (provider, vendor) {
        (Spikonado, "openai" | "google" | "xai")
        | (Openai | Chatgpt | Xai | Grok, _)
        | (Azure | Neon, "openai") => serde_json::json!({ "type": "web_search" }),
        // Vertex AI and Azure serve only this version.
        (Anthropic, _) | (Vertex | Azure, "anthropic") => {
            serde_json::json!({ "type": "web_search_20250305", "name": "web_search" })
        }
        // Vertex rejects grounding combined with our function declarations.
        (Google, _) => serde_json::json!({ "googleSearch": {} }),
        _ => return None,
    };
    let mut params = serde_json::Map::from_iter([("tools".to_string(), serde_json::json!([tool]))]);
    // The Gemini API needs this to mix built-in and function tools, and Vertex AI rejects it.
    if provider == Google {
        params.insert(
            "toolConfig".to_string(),
            serde_json::json!({ "includeServerSideToolInvocations": true }),
        );
    }
    Some(params)
}

#[derive(Clone, Default)]
struct CompletionMetadata(Arc<Mutex<Option<CompletedTurn>>>);

struct CompletedTurn {
    turn: usize,
    origin: rig::message::Origin,
    sources: String,
}

impl CompletionMetadata {
    fn take_for(&self, turn: usize) -> Option<CompletedTurn> {
        let mut saved = self.0.lock().ok()?;
        if saved.as_ref()?.turn != turn {
            return None;
        }
        saved.take()
    }
}

impl AgentHook for CompletionMetadata {
    fn observes(&self, kind: StepEventKind) -> bool {
        kind == StepEventKind::CompletionDispatch
    }

    async fn on_outcome(&self, _context: &HookContext, event: OutcomeEvent<'_>) -> OutcomeAction {
        if let Some(response) = event.completion()
            && let Ok(mut completed) = self.0.lock()
        {
            // Gemini can send grounding metadata after the cited text block has closed.
            *completed = Some(CompletedTurn {
                turn: event.turn,
                origin: response.origin.clone(),
                sources: transcript_sink::cited_sources(&response.choice),
            });
        }
        OutcomeAction::Proceed
    }
}

pub(crate) async fn resume_context_handoff(
    agent: &mut rig::Agent,
    summary: &str,
    workspace_context: Vec<Message>,
    deferred_prompt: Option<Message>,
    save: impl std::future::Future<Output = anyhow::Result<ClaimStatus>>,
    next_model: impl std::future::Future<Output = anyhow::Result<Option<DynModel<Completion>>>>,
) -> anyhow::Result<Option<(Vec<Message>, Message)>> {
    if save.await? == ClaimStatus::Lost {
        return Ok(None);
    }
    if let Some(model) = next_model.await? {
        agent.set_model(model);
    }
    let mut history = vec![Message::user(context_summary_text(summary))];
    history.extend(workspace_context);
    let prompt = match deferred_prompt {
        Some(pending) => pending,
        None => history.pop().expect("the history holds the summary"),
    };
    Ok(Some((history, prompt)))
}

pub(crate) async fn resume_without_provider_handoff(
    agent: &mut rig::Agent,
    history: Vec<Message>,
    prompt: Message,
    record: impl std::future::Future<Output = anyhow::Result<ClaimStatus>>,
    next_model: impl std::future::Future<Output = anyhow::Result<DynModel<Completion>>>,
) -> anyhow::Result<Option<(Vec<Message>, Message)>> {
    if record.await? == ClaimStatus::Lost {
        return Ok(None);
    }
    agent.set_model(next_model.await?);
    Ok(Some((without_reasoning_traces(history), prompt)))
}

async fn run_with_completion_model(
    model: DynModel<Completion>,
    runtime: RuntimeClient,
    request: AgentProviderRequest,
    mut target: AgentProvider,
    switch: Option<ProviderSwitchHandoff>,
    omit_prior_reasoning: bool,
) -> AgentProviderOutcome {
    let without_summary = |result| AgentProviderOutcome {
        result,
        analytics_summary: None,
    };
    let legacy_origin = model
        .id()
        .map(|id| rig::message::Origin::new("openai.responses", model.name(), id));
    let tool_call_tracker = ToolCallTracker::new(&request.run_id, &request.claim_id);
    let tools = agent_tools(
        runtime.clone(),
        &request,
        tool_call_tracker.clone(),
        max_yield_ms(request.usage_pricing.cache_write_ttl.as_deref()),
    );
    let cwd = tools.cwd.clone();
    let context_handoff_hook = ContextHandoffHook::new(
        request.context_budget.auto_handoff_token_limit,
        request.context_tokens,
    );
    let agent = AgentBuilder::new(model)
        .tool(tools.apply_patch)
        .tool(tools.control_cmd)
        .tool(tools.exec_cmd)
        .tool(tools.read_skill)
        .tool(tools.scrape_url)
        .tool(tools.lookup_parts)
        .tool(tools.poll_cmd)
        .tool(tools.bind_artifact)
        .tool(tools.list_artifacts)
        .tool(tools.save_artifact)
        .tool(tools.delete_artifact)
        .tool(tools.parse_file)
        .tool(tools.spawn_subagent)
        .tool(tools.control_subagent)
        .tool(tools.poll_subagent)
        .tool(tools.list_threads)
        .tool(tools.download_threads)
        .tool(tools.set_cwd)
        .tool(tools.search_integrations)
        .tool(tools.service_describe)
        .tool(tools.service_tool_describe)
        .tool(tools.service_call)
        .tool(tools.link_prs)
        .tool(tools.poll_pr);
    let agent = if request.offers_questions() {
        agent
            .tool(tools.ask_question)
            .tool(tools.poll_question)
            .tool(tools.request_integration)
    } else {
        agent
    };
    let agent = if request.is_child {
        agent
    } else if request.allow_interaction {
        agent
            .tool(tools.card_checkout)
            .tool(tools.poll_checkout)
            .tool(tools.report_order)
    } else {
        agent.tool(tools.poll_checkout).tool(tools.report_order)
    };
    let mut agent = agent.build();

    tracing::info!("built agent {}", request.run_id);
    tracing::info!("prompting model {}", request.run_id);

    let mut transcript = match TranscriptSink::start(
        runtime.clone(),
        request.live.clone(),
        request.run_id.clone(),
        request.claim_id.clone(),
        request.thread_id.clone(),
        tool_call_tracker.clone(),
    )
    .await
    {
        Ok(sink) => sink,
        Err(error) => return without_summary(transcript_error(error)),
    };

    let prompt_hook = AgentPromptHook::new(tool_call_tracker.clone());
    let generation_tracker = GenerationTracker::new(GenerationContext {
        user_id: &request.user_id,
        run_id: &request.run_id,
        thread_id: &request.thread_id,
        initial_provider: target.completion_provider,
        context_budget: request.context_budget.clone(),
        session_id: request.posthog_session_id.as_deref(),
        client: request.client.as_deref(),
        is_subagent: request.is_child,
    });
    let mut stream_recovery = StreamRecovery::default();
    let mut recovery_delay = Duration::ZERO;
    let mut finished = match runtime.run_finished_subscription(&request.run_id).await {
        Ok(subscription) => subscription,
        Err(error) => return without_summary(AgentProviderResult::Failed { error }),
    };

    let mut history = request.prior_history;
    if let Some(origin) = &legacy_origin {
        crate::types::assign_unidentified_legacy_history_origin(&mut history, origin);
    }
    let mut prompt = request.prompt;
    let mut pending_begin = Some(request.begin_prompts);
    let mut deferred_prompt = None;
    let mut observed_calls = 0;

    if omit_prior_reasoning {
        match runtime
            .omit_reasoning_replay(&request.run_id, &request.claim_id)
            .await
        {
            Ok(ClaimStatus::Active) => {}
            Ok(ClaimStatus::Lost) => return without_summary(AgentProviderResult::Cancelled),
            Err(error) => return without_summary(transcript_error(error)),
        }
        history = without_reasoning_traces(history);
    }
    let mut provider_switch = switch.map(|switch| PendingProviderSwitch {
        switch,
        history: history.clone(),
        prompt: prompt.clone(),
    });

    if provider_switch.is_some()
        || (request.defer_prompt_for_context_handoff && context_handoff_hook.handoff_due())
    {
        if request.defer_prompt_for_context_handoff {
            deferred_prompt = Some(prompt);
        } else {
            history.push(prompt);
        }
        prompt = handoff_prompt();
        context_handoff_hook.start_handoff();
        generation_tracker.start_handoff(
            if provider_switch.is_some() {
                HandoffTrigger::ProviderSwitch
            } else {
                HandoffTrigger::ContextLimit
            },
            context_handoff_hook.context_tokens(),
        );
    }

    macro_rules! continue_without_handoff {
        ($stream:ident, $generations:lifetime, $agent_run:lifetime, $reason:expr) => {{
            drop($stream);
            let pending = provider_switch.take().expect("provider-switch handoff");
            let reason: &str = &$reason;
            // The new model may still work on subscriptions that failed the old one.
            if let Some(client) = target.chatgpt_client.as_mut() {
                client.reset_attempts();
            }
            tracing::warn!(
                "provider switch context handoff failed ({}); continuing on the selected provider without it",
                reason
            );
            match resume_without_provider_handoff(
                &mut agent,
                pending.history,
                pending.prompt,
                runtime.omit_reasoning_replay(&request.run_id, &request.claim_id),
                target.start_model(
                    &runtime,
                    &request.run_id,
                    &request.claim_id,
                    &request.base_instructions,
                ),
            )
            .await
            {
                Ok(Some((next_history, next_prompt))) => {
                    generation_tracker.finish_handoff(HandoffOutcome::ContinuedWithoutHandoff { reason });
                    history = next_history;
                    prompt = next_prompt;
                    deferred_prompt = None;
                    context_handoff_hook.restart();
                    stream_recovery.reset();
                    continue $generations;
                }
                Ok(None) => break $agent_run AgentProviderResult::Cancelled,
                Err(error) => break $agent_run AgentProviderResult::Failed { error },
            }
        }};
    }

    let result = 'agent_run: {
        'generations: loop {
            let switch = provider_switch.as_ref().map(|pending| &pending.switch);
            let source = usage_source(
                &target,
                &request.service_tier,
                &request.usage_pricing,
                switch,
            );
            let effort = switch
                .map(|switch| switch.handoff.reasoning_effort.as_str())
                .unwrap_or(&request.reasoning_effort);
            let options = match generation_options(effort) {
                Ok(options) => options,
                Err(error) => break 'agent_run AgentProviderResult::Failed { error },
            };
            if deferred_prompt.is_none()
                && let Some(begin_prompts) = pending_begin.take()
            {
                match runtime
                    .begin_run(&request.run_id, &request.claim_id, &begin_prompts, None)
                    .await
                {
                    Ok(ClaimStatus::Active) => {}
                    Ok(ClaimStatus::Lost) => break 'agent_run AgentProviderResult::Cancelled,
                    Err(error) => break 'agent_run transcript_error(error),
                }
            }
            let mut final_response_received = false;
            let mut pending_turn = None;
            let completion_metadata = CompletionMetadata::default();
            let ready_at = tokio::time::Instant::now() + recovery_delay;
            recovery_delay = Duration::ZERO;
            let mut params = service_tier_params(source.provider, &source.service_tier);
            let route = switch.map_or(&target.model_route, |switch| &switch.route);
            params.extend(prompt_cache_params(
                source.provider,
                &route.vendor,
                source.pricing.cache_write_ttl.as_deref(),
            ));
            let registry = agent.tool_server_handle();
            // Provider tools execute before the handoff hook can refuse a dispatch.
            if context_handoff_hook.is_writing() {
                registry.remove_tool("web_search");
            } else if request.free_plan
                && let Some(search) =
                    native_web_search_params(source.provider, &target.model_route.vendor)
            {
                registry.remove_tool("web_search");
                params.extend(search);
            } else {
                registry.add_tool(tools.web_search.clone());
            }
            let mut stream = agent
                .prompt(prompt)
                .options(options)
                .merge_additional_params(params)
                .history(history)
                .max_turns(AGENT_MAX_TURNS)
                .add_hook(completion_metadata.clone())
                .add_hook(context_handoff_hook.clone())
                .add_hook(ImageLimit::new(source.provider, &route.vendor))
                .add_hook(prompt_hook.clone())
                .add_hook(stream_recovery.hook())
                .add_hook(generation_tracker.clone())
                .max_invalid_tool_call_retries(MAX_INVALID_TOOL_CALL_RETRIES)
                .stream();
            loop {
                tokio::select! {
                    biased;
                    _ = request.cancellation.cancelled() => {
                        break 'agent_run AgentProviderResult::Cancelled;
                    }
                    _ = sleep(transcript.publish_delay()), if transcript.has_unpublished() => {
                        transcript.publish_if_needed(true);
                    }
                    update = finished.next() => {
                        match update {
                            Some(result) => {
                                match RuntimeClient::decode_run_finished_update(result) {
                                    Ok(true) => break 'agent_run AgentProviderResult::Cancelled,
                                    Ok(false) => {}
                                    Err(error) => break 'agent_run AgentProviderResult::Failed { error },
                                }
                            }
                            None => {
                                break 'agent_run AgentProviderResult::Failed {
                                    error: anyhow!("Run status subscription ended before the run completed."),
                                };
                            }
                        }
                    }
                    item = async {
                        tokio::time::sleep_until(ready_at).await;
                        stream.next().await
                    } => {
                        if let Some(completed) = pending_turn.and_then(|turn| completion_metadata.take_for(turn))
                        {
                            transcript.record_completion(completed);
                            pending_turn = None;
                        }
                        if matches!(
                            item,
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(_)))
                        ) {
                            generation_tracker.mark_first_token();
                        }
                        let calls = context_handoff_hook.completion_calls();
                        if calls != observed_calls {
                            if let Err(error) = transcript.begin_completion_call().await {
                                break 'agent_run transcript_error(error);
                            }
                            observed_calls = calls;
                        }
                        match item {
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(_)))
                            | Some(Ok(rig::agent::MultiTurnStreamItem::FinalResponse(_)))
                                if context_handoff_hook.is_writing() => {}
                            Some(Ok(rig::agent::MultiTurnStreamItem::CompletionCall(call))) => {
                                transcript.finish_completion_call();
                                let call_usage = source.call_usage(call.usage, &call.raw);
                                generation_tracker.capture(
                                    call.call_index + 1,
                                    &source,
                                    effort,
                                    context_handoff_hook.is_writing(),
                                    call_usage.as_ref(),
                                    call.finish_reason.as_ref(),
                                );
                                if let Some(call_usage) = &call_usage
                                    && let Err(error) = runtime.record_model_call(
                                        &request.run_id, &request.claim_id, observed_calls, call_usage,
                                    ).await
                                {
                                    break 'agent_run transcript_error(error);
                                }
                                let tokens = context_handoff_hook.record_usage(call.usage);
                                if !context_handoff_hook.is_writing() {
                                    transcript.record_context_tokens(tokens);
                                    transcript.record_stream_parts();
                                    pending_turn = Some(call.call_index + 1);
                                }
                                if let Some(error) = incomplete_completion_error(call.finish_reason.as_ref()) {
                                    if context_handoff_hook.is_writing() && provider_switch.is_some() {
                                        continue_without_handoff!(stream, 'generations, 'agent_run, format!("{error:#}"));
                                    } else {
                                        break 'agent_run AgentProviderResult::Failed {
                                            error: if context_handoff_hook.is_writing() {
                                                error.context("Context handoff failed: the model response was incomplete.")
                                            } else { error },
                                        };
                                    }
                                }
                                stream_recovery.reset();
                                if let Some(client) = target.chatgpt_client.as_mut() {
                                    client.reset_attempts();
                                }
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::FinalResponse(_))) => {
                                final_response_received = true;
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(
                                Item::Event(StreamEvent::Text { part, text }),
                            ))) => {
                                transcript.push_streamed_text(part.index(), &text);
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(
                                Item::Event(StreamEvent::Start { part, kind: rig::streaming::PartKind::Reasoning, .. }),
                            ))) => {
                                transcript.push_reasoning(part.index(), "");
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(
                                Item::Event(StreamEvent::Reasoning { part, text }),
                            ))) => {
                                transcript.push_reasoning(part.index(), &text);
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(
                                Item::Event(StreamEvent::End { part, content }),
                            ))) => {
                                match content {
                                    AssistantContent::Text(text) => {
                                        transcript.complete_text(part.index(), &text);
                                    }
                                    AssistantContent::Reasoning(reasoning) => {
                                        transcript.complete_reasoning(part.index(), &reasoning);
                                    }
                                    AssistantContent::ToolCall(tool_call) => {
                                        transcript.push_tool_call(part.index(), tool_call);
                                    }
                                    AssistantContent::Opaque(item) if item.kind() == Some("web_search_call") => {
                                        transcript.skip_search_reasoning(part.index());
                                    }
                                    _ => {}
                                }
                            }
                            Some(Err(rig::completion::PromptError::Cancelled { reason, .. }))
                                if reason == HANDOFF_SUBMITTED => {
                                let Some(summary) = context_handoff_hook.take_summary() else {
                                    if provider_switch.is_some() {
                                        continue_without_handoff!(stream, 'generations, 'agent_run, "no valid document was submitted");
                                    }
                                    break 'agent_run AgentProviderResult::Failed {
                                        error: anyhow!("Context handoff failed: no valid document was submitted."),
                                    };
                                };
                                let summary = redact_secrets(&summary);
                                drop(stream);
                                let next_model = async {
                                    match provider_switch.take() {
                                        Some(_) => target.start_model(
                                            &runtime, &request.run_id, &request.claim_id,
                                            &request.base_instructions,
                                        ).await.map(Some),
                                        None => Ok(None),
                                    }
                                };
                                let live_context = request.workspace_context.prompts(&cwd.get());
                                let handoff = ContextHandoffWrite {
                                    summary: &summary,
                                    completion_attempt_seq: transcript.attempt_seq(),
                                };
                                let begins_run = deferred_prompt.is_some() && pending_begin.take().is_some();
                                let save = async {
                                    if begins_run {
                                        runtime.begin_run(
                                            &request.run_id, &request.claim_id,
                                            &live_context, Some(&handoff),
                                        ).await
                                    } else {
                                        runtime.save_context_handoff(
                                            &request.run_id, &request.claim_id,
                                            &handoff, &live_context,
                                        ).await
                                    }
                                };
                                let handoff_context =
                                    live_context.iter().map(HiddenPrompt::message).collect();
                                match resume_context_handoff(
                                    &mut agent, &summary, handoff_context,
                                    deferred_prompt.take(), save, next_model,
                                ).await {
                                    Ok(Some((next_history, next_prompt))) => {
                                        history = next_history;
                                        prompt = next_prompt;
                                        generation_tracker.finish_handoff(HandoffOutcome::Resumed);
                                    }
                                    Ok(None) => break 'agent_run AgentProviderResult::Cancelled,
                                    Err(error) => break 'agent_run transcript_error(error),
                                }
                                if let Err(error) = transcript.advance_attempt().await {
                                    break 'agent_run transcript_error(error);
                                }
                                context_handoff_hook.restart();
                                continue 'generations;
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::ToolExecutionCommitted { .. })) => {
                                if !context_handoff_hook.is_writing()
                                    && let Err(error) = transcript.begin_next_turn_after_tools().await
                                {
                                    break 'agent_run transcript_error(error);
                                }
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::ToolCall { .. })) => {
                                // Rig emits this after the turn commits and before its tools run, so
                                // persisting here keeps the calls when the run stops mid-tool.
                                if !context_handoff_hook.is_writing()
                                    && let Err(error) = transcript.finalize_turn_if_streamed().await
                                {
                                    break 'agent_run transcript_error(error);
                                }
                            }
                            Some(Ok(rig::agent::MultiTurnStreamItem::StreamAssistantItem(_)))
                            | Some(Ok(rig::agent::MultiTurnStreamItem::ToolResult { .. })) => {}
                            Some(Ok(rig::agent::MultiTurnStreamItem::ModelTurnRetried { .. })) => {
                                if let Err(error) = transcript.retry_attempt().await {
                                    break 'agent_run transcript_error(error);
                                }
                                final_response_received = false;
                            }
                            Some(Ok(_)) => {}
                            Some(Err(error)) => {
                                let failed_usage = source.failed_claude_call(&error);
                                generation_tracker.capture_failure(
                                    &source,
                                    effort,
                                    context_handoff_hook.is_writing(),
                                    failed_usage.as_ref(),
                                    &error,
                                );
                                if let Some(usage) = &failed_usage
                                    && let Err(error) = runtime.record_model_call(
                                        &request.run_id, &request.claim_id, observed_calls, usage,
                                    ).await
                                {
                                    break 'agent_run transcript_error(error);
                                }
                                if let Some(handoff_history) = context_handoff_hook.take_handoff_history() {
                                    history = handoff_history;
                                    prompt = handoff_prompt();
                                    context_handoff_hook.start_handoff();
                                    generation_tracker.start_handoff(
                                        HandoffTrigger::ContextLimit,
                                        context_handoff_hook.context_tokens(),
                                    );
                                    continue 'generations;
                                }
                                if let Some((next_history, next_prompt, delay)) = stream_recovery.resume(&error, source.provider) {
                                    drop(stream);
                                    tracing::warn!("provider stream was interrupted; retrying the failed turn in {delay:?}");
                                    history = next_history;
                                    prompt = next_prompt;
                                    recovery_delay = delay;
                                    if let Err(error) = transcript.retry_attempt().await {
                                        break 'agent_run transcript_error(error);
                                    }
                                    continue 'generations;
                                }
                                if provider_switch.is_none()
                                    && (target.completion_provider == CompletionProvider::Chatgpt
                                        || !target.fallback_providers.is_empty())
                                    && warrants_fallback(&error)
                                    && let Some((next_history, next_prompt)) = stream_recovery.take_input()
                                {
                                    drop(stream);
                                    let previous_provider = target.completion_provider;
                                    let next_model = async {
                                        if !target.fall_back(&runtime, &request.run_id, &request.claim_id, anyhow!(error)).await? {
                                            return Ok(None);
                                        }
                                        target.start_model(
                                            &runtime, &request.run_id, &request.claim_id,
                                            &request.base_instructions,
                                        ).await.map(Some)
                                    };
                                    match next_model.await {
                                        Ok(Some(model)) => agent.set_model(model),
                                        Ok(None) => break 'agent_run transcript_error(provider_failures(std::mem::take(&mut target.failures))),
                                        Err(error) => break 'agent_run transcript_error(error),
                                    }
                                    history = if target.completion_provider == previous_provider {
                                        next_history
                                    } else {
                                        without_reasoning_traces(next_history)
                                    };
                                    prompt = next_prompt;
                                    stream_recovery.reset();
                                    if let Err(error) = transcript.retry_attempt().await {
                                        break 'agent_run transcript_error(error);
                                    }
                                    continue 'generations;
                                }
                                if let Some(pending) = &provider_switch
                                    && source.provider == CompletionProvider::Chatgpt
                                    && warrants_fallback(&error)
                                    && target.next_chatgpt_subscription(&format!("the handoff in run {}", request.run_id), &error).await
                                    && let Some((next_history, next_prompt)) = stream_recovery.take_input()
                                {
                                    match target.handoff_model(
                                        &runtime, &request.run_id, &request.claim_id,
                                        &request.base_instructions, &pending.switch,
                                    ).await {
                                        Ok(model) => agent.set_model(model),
                                        Err(error) => continue_without_handoff!(stream, 'generations, 'agent_run, format!("{error:#}")),
                                    }
                                    drop(stream);
                                    history = next_history;
                                    prompt = next_prompt;
                                    stream_recovery.reset();
                                    if let Err(error) = transcript.retry_attempt().await {
                                        break 'agent_run transcript_error(error);
                                    }
                                    continue 'generations;
                                }
                                if context_handoff_hook.is_writing() && provider_switch.is_some() {
                                    continue_without_handoff!(stream, 'generations, 'agent_run, format!("{error:#}"));
                                } else if context_handoff_hook.is_writing() {
                                    break 'agent_run AgentProviderResult::Failed {
                                        error: anyhow!(error).context("Context handoff failed. Retry to continue the conversation."),
                                    };
                                } else if is_provider_failure(&error) {
                                    target.failures.push((target.completion_provider, anyhow!(error)));
                                    break 'agent_run transcript_error(provider_failures(std::mem::take(&mut target.failures)));
                                } else {
                                    break 'agent_run transcript_error(anyhow!(error));
                                }
                            }
                            None => {
                                if context_handoff_hook.is_writing() {
                                    if provider_switch.is_some() {
                                        continue_without_handoff!(stream, 'generations, 'agent_run,
                                            "the handoff ended without submitting a document"
                                        );
                                    }
                                    break 'agent_run AgentProviderResult::Failed {
                                        error: anyhow!("Context handoff ended without submitting a document."),
                                    };
                                }
                                if !final_response_received {
                                    break 'agent_run AgentProviderResult::Failed {
                                        error: anyhow!("Agent stream ended without a final response."),
                                    };
                                }
                                if let Err(error) = transcript.finalize_turn().await {
                                    break 'agent_run transcript_error(error);
                                }
                                break 'agent_run AgentProviderResult::Completed;
                            }
                        }
                    }
                }
            }
        }
    };
    generation_tracker.finish_handoff(match &result {
        AgentProviderResult::Failed { error } => HandoffOutcome::Failed { error },
        _ => HandoffOutcome::Cancelled,
    });
    AgentProviderOutcome {
        result,
        analytics_summary: Some(generation_tracker.summary()),
    }
}

fn transcript_error(error: anyhow::Error) -> AgentProviderResult {
    match classify_provider_error(&error) {
        ProviderErrorDisposition::Superseded => AgentProviderResult::Superseded { error },
        ProviderErrorDisposition::Cancelled => AgentProviderResult::Cancelled,
        ProviderErrorDisposition::Failed => AgentProviderResult::Failed { error },
    }
}

#[cfg(test)]
mod reasoning_integration_tests;

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) mod test_support;
