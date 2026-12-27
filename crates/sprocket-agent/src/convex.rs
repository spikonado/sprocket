use anyhow::Context;
use convex::{FunctionResult, Value};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use sprocket_convex::{Client as ConvexRpcClient, RunStatus, Subscription, decode_function_result};
use sprocket_transcript::blobs::{self, StoredPart, TranscriptBlob};
use sprocket_transcript::{
    RemoteTranscriptState, TranscriptCompletionBody, TranscriptPart, TranscriptPartKind,
    parse_remote_page,
};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::sleep;

use crate::secret_redaction::{redact_completion_item, redact_secrets};
use crate::types::{
    ApiKeyCredential, AzureCredential, BearerCredential, ClaudeCredential, CompletionProvider,
    CreateRunResponse, NeonCredential, RenewClaimResponse, RunAgentRequest, RunContextResponse,
    StartRunResponse, VertexCredential,
};
use crate::workspace_context::HiddenPrompt;

const TRANSPORT_MAX_ATTEMPTS: usize = 3;
const TRANSPORT_INITIAL_RETRY_DELAY: Duration = Duration::from_millis(250);

#[derive(Debug, Deserialize)]
pub(crate) struct PartsMutationResponse {
    pub(crate) accepted: bool,
    pub(crate) parts: Vec<StoredPart>,
}

#[derive(Deserialize)]
struct CompletionMutationResponse {
    parts: Vec<StoredPart>,
}

/// What the model saw, for a part whose Convex copy is redacted. Local transcripts keep this,
/// because later runs replay them and changed text loses the provider's cache and reasoning.
pub(crate) enum OriginalBody {
    Prompt(Arc<str>),
    Completion(Vec<serde_json::Value>),
    ToolResult {
        status: &'static str,
        output: serde_json::Value,
    },
}

impl OriginalBody {
    /// Returns `false` when `part` holds something else, such as a cancelled tool's result.
    fn restore(&self, part: &mut TranscriptPart) -> bool {
        match self {
            Self::Prompt(text) => {
                let Some(prompt) = part.prompt.as_mut().filter(|body| body.hidden.is_none()) else {
                    return false;
                };
                prompt.text = text.to_string();
            }
            Self::Completion(items) => {
                if part.kind != TranscriptPartKind::Completion {
                    return false;
                }
                part.completion = Some(TranscriptCompletionBody {
                    items: items.clone(),
                });
            }
            Self::ToolResult { status, output } => {
                let Some(tool) = part.tool.as_mut().filter(|tool| tool.status == *status) else {
                    return false;
                };
                tool.output = Some(output.clone());
            }
        }
        true
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum FailedStartCleanup {
    Finalized,
    Pending,
    StandDown,
}

pub(crate) struct ContextHandoffWrite<'a> {
    /// Already redacted, since the model reads the same text as later runs.
    pub(crate) summary: &'a str,
    pub(crate) completion_attempt_seq: u64,
}

impl ContextHandoffWrite<'_> {
    fn args(&self) -> BTreeMap<String, Value> {
        let mut args = BTreeMap::new();
        args.insert("summary".to_string(), self.summary.to_string().into());
        args.insert(
            "completionAttemptSeq".to_string(),
            Value::Float64(self.completion_attempt_seq as f64),
        );
        args
    }
}

#[derive(Clone)]
pub(crate) struct RuntimeClient {
    pub(crate) output: Option<Arc<crate::RunOutput>>,
    client: ConvexRpcClient,
    execution_secret: String,
    /// Empty for recovered runs, which only have the redacted prompt.
    submitted_prompt: Arc<str>,
}

/// Authenticates calls for one thread title request from `threadTitles`.
#[derive(Clone)]
pub(crate) struct ThreadTitleGrant {
    pub(crate) client: ConvexRpcClient,
    pub(crate) request_id: String,
    pub(crate) secret: String,
}

impl ThreadTitleGrant {
    fn args<const N: usize>(&self, extra: [(&str, Value); N]) -> BTreeMap<String, Value> {
        [
            ("requestId", self.request_id.clone().into()),
            ("secret", self.secret.clone().into()),
        ]
        .into_iter()
        .chain(extra)
        .map(|(key, value)| (key.to_string(), value))
        .collect()
    }

    pub(crate) async fn action<T: DeserializeOwned, const N: usize>(
        &self,
        function: &str,
        extra: [(&str, Value); N],
    ) -> anyhow::Result<T> {
        decode_function_result(
            self.client.action(function, self.args(extra)).await?,
            function,
        )
    }

    pub(crate) async fn mutation<T: DeserializeOwned, const N: usize>(
        &self,
        function: &str,
        extra: [(&str, Value); N],
    ) -> anyhow::Result<T> {
        decode_function_result(
            self.client.mutation(function, self.args(extra)).await?,
            function,
        )
    }

    async fn credential<T: DeserializeOwned>(
        &self,
        provider: CompletionProvider,
    ) -> anyhow::Result<T> {
        self.action(
            "threadTitles:issueCredential",
            [("provider", provider.as_str().into())],
        )
        .await
    }
}

/// Where provider credentials come from: an active run claim, or a thread title grant.
#[derive(Clone)]
pub(crate) enum CredentialSource {
    Run {
        runtime: RuntimeClient,
        run_id: String,
        claim_id: String,
    },
    ThreadTitle(ThreadTitleGrant),
}

impl CredentialSource {
    pub(crate) async fn gateway(&self) -> anyhow::Result<BearerCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => runtime.issue_gateway_credential(run_id, claim_id).await,
            Self::ThreadTitle(grant) => grant.credential(CompletionProvider::Spikonado).await,
        }
    }

    pub(crate) async fn api_key(
        &self,
        provider: CompletionProvider,
    ) -> anyhow::Result<ApiKeyCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => runtime.issue_api_key(run_id, claim_id, provider).await,
            Self::ThreadTitle(grant) => grant.credential(provider).await,
        }
    }

    pub(crate) async fn claude(&self) -> anyhow::Result<ClaudeCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => runtime.issue_claude_credential(run_id, claim_id).await,
            Self::ThreadTitle(grant) => grant.credential(CompletionProvider::Claude).await,
        }
    }

    pub(crate) async fn vertex(&self) -> anyhow::Result<VertexCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => runtime.issue_vertex_credential(run_id, claim_id).await,
            Self::ThreadTitle(grant) => grant.credential(CompletionProvider::Vertex).await,
        }
    }

    pub(crate) async fn azure(&self) -> anyhow::Result<AzureCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => {
                runtime
                    .action_json(
                        "providerCredentials:issueAzureCredential",
                        runtime.run_args_with_claim(run_id, claim_id),
                    )
                    .await
            }
            Self::ThreadTitle(grant) => grant.credential(CompletionProvider::Azure).await,
        }
    }

    pub(crate) async fn neon(&self) -> anyhow::Result<NeonCredential> {
        match self {
            Self::Run {
                runtime,
                run_id,
                claim_id,
            } => {
                runtime
                    .action_json(
                        "providerCredentials:issueNeonCredential",
                        runtime.run_args_with_claim(run_id, claim_id),
                    )
                    .await
            }
            Self::ThreadTitle(grant) => grant.credential(CompletionProvider::Neon).await,
        }
    }
}

#[derive(Debug)]
pub(crate) enum MutationFailure {
    Transport(anyhow::Error),
    Functional(anyhow::Error),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(from = "bool")]
pub(crate) enum ClaimStatus {
    Active,
    Lost,
}

impl From<bool> for ClaimStatus {
    fn from(active: bool) -> Self {
        if active { Self::Active } else { Self::Lost }
    }
}

impl RuntimeClient {
    pub(crate) async fn record_parts(&self, parts: impl IntoIterator<Item = StoredPart>) {
        self.record_parts_with(parts, None).await;
    }

    /// Skips R2 parts that `original` doesn't fill in. Those were recorded when written, and the
    /// host's transcript sync downloads any that are missing.
    pub(crate) async fn record_parts_with(
        &self,
        parts: impl IntoIterator<Item = StoredPart>,
        original: Option<&OriginalBody>,
    ) {
        let output = self
            .output
            .as_ref()
            .expect("run transcript writer is initialized");
        let mut recorded = Vec::new();
        for StoredPart { mut part, blob } in parts {
            if original.is_some_and(|original| original.restore(&mut part)) {
                output.record_original(&part).await;
            } else if blob.is_none() {
                recorded.push(part);
            }
        }
        output.record_parts(&recorded).await;
    }

    /// Uploads a part body to R2. Returns `None` for a body that stays inline: a small one, or
    /// one whose upload failed, so an R2 outage only costs Convex storage.
    pub(crate) async fn upload_body(
        &self,
        run_id: &str,
        body: serde_json::Map<String, serde_json::Value>,
    ) -> Option<TranscriptBlob> {
        let encoded = blobs::encode(body)?;
        let mut args = self.run_args(run_id);
        args.insert("blob".to_string(), blob_arg(&encoded.blob));
        let uploaded = async {
            let upload = self
                .idempotent_mutation("transcriptBlobs:prepareUploadForRun", args)
                .await?;
            blobs::upload(upload, &encoded).await
        };
        match uploaded.await {
            Ok(()) => Some(encoded.blob),
            Err(error) => {
                tracing::warn!(
                    "storing a transcript body inline after its upload failed: {error:#}"
                );
                None
            }
        }
    }

    pub(crate) fn with_execution_secret(&self, execution_secret: String) -> Self {
        Self {
            execution_secret,
            ..self.clone()
        }
    }

    pub(crate) fn from_request(request: &RunAgentRequest) -> Self {
        Self {
            output: None,
            client: request.run_convex.clone(),
            execution_secret: request.execution_secret.clone(),
            submitted_prompt: request.prompt.trim().into(),
        }
    }

    pub(crate) async fn query_json<T: for<'de> Deserialize<'de>>(
        &self,
        function: &str,
        mut args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        self.add_execution_secret(&mut args);
        tracing::info!("query start {function}");
        let result = self.client.query(function, args).await?;
        tracing::info!("query done {function}");
        decode_function_result(result, function)
    }

    pub(crate) async fn mutation_json<T: for<'de> Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        self.mutation_checked(function, args)
            .await
            .map_err(|failure| match failure {
                MutationFailure::Transport(error) | MutationFailure::Functional(error) => error,
            })
    }

    pub(crate) async fn mutation_checked<T: for<'de> Deserialize<'de>>(
        &self,
        function: &str,
        mut args: BTreeMap<String, Value>,
    ) -> Result<T, MutationFailure> {
        self.add_execution_secret(&mut args);
        tracing::info!("mutation start {function}");
        let result = self
            .client
            .mutation(function, args)
            .await
            .map_err(MutationFailure::Transport)?;
        tracing::info!("mutation done {function}");
        decode_function_result(result, function).map_err(MutationFailure::Functional)
    }

    pub(crate) async fn action_json<T: for<'de> Deserialize<'de>>(
        &self,
        function: &str,
        mut args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        self.add_execution_secret(&mut args);
        tracing::info!("action start {function}");
        let result = self.client.action(function, args).await?;
        tracing::info!("action done {function}");
        decode_function_result(result, function)
    }

    pub(crate) async fn mutation_unit(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<()> {
        let _: serde_json::Value = self.mutation_json(function, args).await?;
        Ok(())
    }

    pub(crate) async fn run_context(&self, run_id: &str) -> anyhow::Result<RunContextResponse> {
        let mut args = self.run_args(run_id);
        args.insert(
            "knownProviders".to_string(),
            CompletionProvider::known_providers_arg(),
        );
        self.query_json("agentRuntime:getContext", args).await
    }

    pub(crate) async fn transcript_state_for_run(
        &self,
        run_id: &str,
        thread_id: &str,
    ) -> anyhow::Result<RemoteTranscriptState> {
        let mut args = self.run_args(run_id);
        args.insert("threadId".into(), thread_id.to_owned().into());
        self.query_json("transcript:getStateForRun", args).await
    }

    pub(crate) async fn transcript_parts_page_for_run(
        &self,
        run_id: &str,
        thread_id: &str,
        start: u32,
        end: u32,
    ) -> anyhow::Result<Vec<TranscriptPart>> {
        let mut args = self.run_args(run_id);
        args.insert("threadId".into(), thread_id.to_owned().into());
        args.insert("start".into(), Value::Float64(f64::from(start)));
        args.insert("end".into(), Value::Float64(f64::from(end)));
        args.insert("order".into(), "desc".to_owned().into());
        args.insert("blobs".into(), true.into());
        let value = self
            .query_json("transcript:getPartsPageForRun", args)
            .await?;
        let parts = parse_remote_page(value, thread_id)?;
        blobs::hydrate(parts, |sha256s| async move {
            let mut args = self.run_args(run_id);
            args.insert("threadId".into(), thread_id.to_owned().into());
            args.insert("sha256s".into(), string_array(&sha256s));
            self.mutation_json("transcriptBlobs:downloadUrlsForRun", args)
                .await
        })
        .await
    }

    pub(crate) async fn file_url_for_run(
        &self,
        run_id: &str,
        file_id: &str,
    ) -> anyhow::Result<String> {
        let mut args = self.run_args(run_id);
        args.insert("fileId".into(), file_id.to_owned().into());
        self.mutation_json("files:urlForRun", args).await
    }

    pub(crate) async fn create_run(
        &self,
        request: &RunAgentRequest,
    ) -> anyhow::Result<CreateRunResponse> {
        let mut args = BTreeMap::new();
        args.insert(
            "submissionId".to_string(),
            request.submission_id.clone().into(),
        );
        if !request.thread_id.is_empty() {
            args.insert("threadId".to_string(), request.thread_id.clone().into());
        }
        if let Some(repository_key) = &request.repository_key {
            args.insert("repositoryKey".to_string(), repository_key.clone().into());
        }
        args.insert("prompt".to_string(), redact_secrets(&request.prompt).into());
        args.insert("fileIds".to_string(), string_array(&request.file_ids));
        args.insert(
            "selectedModel".to_string(),
            request.selected_model.clone().into(),
        );
        args.insert(
            "completionProvider".to_string(),
            request.completion_provider.as_str().into(),
        );
        args.insert(
            "reasoningEffort".to_string(),
            request.reasoning_effort.clone().into(),
        );
        args.insert(
            "serviceTier".to_string(),
            request.service_tier.clone().into(),
        );
        args.insert(
            "agentVersion".to_string(),
            sprocket_workspace::SPROCKET_VERSION.to_string().into(),
        );
        if let Some(client) = &request.client {
            args.insert("client".to_string(), client.clone().into());
        }
        args.insert(
            "machineId".to_string(),
            request.installation_id.clone().into(),
        );
        if let Some(continuation_of_run_id) = &request.continuation_of_run_id {
            args.insert(
                "continuationOfRunId".to_string(),
                continuation_of_run_id.clone().into(),
            );
        }
        if request.automatic_recovery {
            args.insert("automaticRecovery".to_string(), Value::Boolean(true));
        }
        self.add_execution_secret(&mut args);

        let mut retry_delay = TRANSPORT_INITIAL_RETRY_DELAY;
        let mut last_error = None;
        for attempt in 1..=TRANSPORT_MAX_ATTEMPTS {
            match request
                .user_convex
                .action("agentRuntime:createGatewayRun", args.clone())
                .await
            {
                Ok(result) => {
                    return decode_function_result(result, "agentRuntime:createGatewayRun");
                }
                Err(error) if attempt < TRANSPORT_MAX_ATTEMPTS => {
                    tracing::warn!(
                        "createGatewayRun transport attempt {attempt} failed; \
                         reconciling with request {}: {error:#}",
                        request.submission_id
                    );
                    sleep(retry_delay).await;
                    retry_delay = retry_delay.saturating_mul(2);
                }
                Err(error) => last_error = Some(error),
            }
        }

        Err(last_error.expect("createGatewayRun retry loop records a final error")).with_context(
            || {
                format!(
                    "agentRuntime:createGatewayRun failed after {TRANSPORT_MAX_ATTEMPTS} attempts"
                )
            },
        )
    }

    pub(crate) async fn start_run(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<StartRunResponse> {
        self.mutation_json(
            "agentRuntime:start",
            self.run_args_with_claim(run_id, claim_id),
        )
        .await
    }

    pub(crate) async fn issue_gateway_credential(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<BearerCredential> {
        self.mutation_json(
            "agentRuntime:issueGatewayCredential",
            self.run_args_with_claim(run_id, claim_id),
        )
        .await
    }

    pub(crate) async fn issue_api_key(
        &self,
        run_id: &str,
        claim_id: &str,
        provider: CompletionProvider,
    ) -> anyhow::Result<ApiKeyCredential> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("provider".to_string(), provider.as_str().into());
        self.action_json("providerCredentials:issueApiKey", args)
            .await
    }

    pub(crate) async fn issue_claude_credential(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<ClaudeCredential> {
        self.action_json(
            "providerCredentials:issueClaudeCredential",
            self.run_args_with_claim(run_id, claim_id),
        )
        .await
    }

    pub(crate) async fn issue_vertex_credential(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<VertexCredential> {
        self.action_json(
            "providerCredentials:issueVertexCredential",
            self.run_args_with_claim(run_id, claim_id),
        )
        .await
    }

    pub(crate) async fn register_completion_attempt(
        &self,
        run_id: &str,
        claim_id: &str,
        attempt_seq: u64,
    ) -> anyhow::Result<()> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("attemptSeq".to_string(), Value::Float64(attempt_seq as f64));
        self.mutation_unit("agentRuntime:registerCompletionAttempt", args)
            .await
    }

    pub(crate) async fn record_model_call(
        &self,
        run_id: &str,
        claim_id: &str,
        call_seq: usize,
        call: &crate::usage::ModelCallUsage,
    ) -> anyhow::Result<()> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("callSeq".to_string(), Value::Float64(call_seq as f64));
        args.insert(
            "call".to_string(),
            Value::try_from(serde_json::to_value(call)?)?,
        );
        self.mutation_unit("agentRuntime:recordModelCall", args)
            .await
    }

    pub(crate) async fn finalize_completion_call(
        &self,
        run_id: &str,
        claim_id: &str,
        attempt_seq: u64,
        original_items: Vec<serde_json::Value>,
        context_tokens: Option<u64>,
    ) -> anyhow::Result<()> {
        let empty_completion = original_items.is_empty();
        let mut items = original_items.clone();
        items.iter_mut().for_each(redact_completion_item);
        let uploaded = self
            .upload_body(
                run_id,
                serde_json::Map::from_iter([("items".to_string(), items.clone().into())]),
            )
            .await;
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("attemptSeq".to_string(), Value::Float64(attempt_seq as f64));
        args.insert(
            "streamId".to_string(),
            crate::hooks::completion_stream_id(run_id, claim_id, attempt_seq).into(),
        );
        args.insert("returnParts".to_string(), true.into());
        args.insert(
            "items".to_string(),
            Value::try_from(serde_json::Value::Array(items))?,
        );
        if let Some(uploaded) = &uploaded {
            args.insert("blob".to_string(), blob_arg(uploaded));
        }
        if let Some(tokens) = context_tokens {
            args.insert(
                "usage".to_string(),
                Value::try_from(serde_json::json!({ "contextTokens": tokens }))?,
            );
        }
        let CompletionMutationResponse { parts } = self
            .idempotent_mutation("agentRuntime:finalizeCompletionCall", args)
            .await?;
        if empty_completion && let Some(output) = &self.output {
            output.empty_completion();
        }
        self.record_parts_with(parts, Some(&OriginalBody::Completion(original_items)))
            .await;
        Ok(())
    }

    pub(crate) async fn finalize_failed_start(
        &self,
        request: &RunAgentRequest,
        last_error: &str,
    ) -> anyhow::Result<FailedStartCleanup> {
        let mut args = BTreeMap::new();
        args.insert(
            "submissionId".to_string(),
            request.submission_id.clone().into(),
        );
        if !request.thread_id.is_empty() {
            args.insert("threadId".to_string(), request.thread_id.clone().into());
        }
        args.insert(
            "selectedModel".to_string(),
            request.selected_model.clone().into(),
        );
        args.insert(
            "completionProvider".to_string(),
            request.completion_provider.as_str().into(),
        );
        args.insert(
            "reasoningEffort".to_string(),
            request.reasoning_effort.clone().into(),
        );
        args.insert(
            "serviceTier".to_string(),
            request.service_tier.clone().into(),
        );
        args.insert("lastError".to_string(), last_error.to_string().into());
        self.mutation_json("agentRuntime:finalizeFailedStart", args)
            .await
    }

    pub(crate) async fn finalize_claim_failure(
        &self,
        run_id: &str,
        claim_id: &str,
        last_error: &str,
    ) -> anyhow::Result<bool> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("lastError".to_string(), last_error.to_string().into());
        self.finalize_mutation("agentRuntime:finalizeClaimFailure", args)
            .await
    }

    pub(crate) async fn renew_claim(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<RenewClaimResponse> {
        self.mutation_json(
            "agentRuntime:renewClaim",
            self.run_args_with_claim(run_id, claim_id),
        )
        .await
    }

    pub(crate) async fn save_context_handoff(
        &self,
        run_id: &str,
        claim_id: &str,
        handoff: &ContextHandoffWrite<'_>,
        workspace_context: &[HiddenPrompt],
    ) -> anyhow::Result<ClaimStatus> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.extend(handoff.args());
        if !workspace_context.is_empty() {
            args.insert(
                "workspaceContext".to_string(),
                Value::try_from(serde_json::to_value(workspace_context)?)?,
            );
        }
        args.insert("returnParts".to_string(), true.into());
        let PartsMutationResponse { accepted, parts } = self
            .idempotent_mutation("agentRuntime:saveContextHandoff", args)
            .await?;
        self.record_parts(parts).await;
        Ok(accepted.into())
    }

    pub(crate) async fn begin_run(
        &self,
        run_id: &str,
        claim_id: &str,
        workspace_context: &[HiddenPrompt],
        handoff: Option<&ContextHandoffWrite<'_>>,
    ) -> anyhow::Result<ClaimStatus> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert(
            "workspaceContext".to_string(),
            Value::try_from(serde_json::to_value(workspace_context)?)?,
        );
        if let Some(handoff) = handoff {
            args.insert("handoff".to_string(), Value::Object(handoff.args()));
        }
        args.insert("returnParts".to_string(), true.into());
        let PartsMutationResponse { accepted, parts } = self
            .idempotent_mutation("agentRuntime:beginRun", args)
            .await?;
        let original = (!self.submitted_prompt.is_empty())
            .then(|| OriginalBody::Prompt(self.submitted_prompt.clone()));
        self.record_parts_with(parts, original.as_ref()).await;
        Ok(accepted.into())
    }

    pub(crate) async fn omit_reasoning_replay(
        &self,
        run_id: &str,
        claim_id: &str,
    ) -> anyhow::Result<ClaimStatus> {
        let args = self.run_args_with_claim(run_id, claim_id);
        self.idempotent_mutation("agentRuntime:omitReasoningReplay", args)
            .await
    }

    pub(crate) async fn fall_back_to_provider(
        &self,
        run_id: &str,
        claim_id: &str,
        provider: CompletionProvider,
    ) -> anyhow::Result<ClaimStatus> {
        let mut args = self.run_args_with_claim(run_id, claim_id);
        args.insert("completionProvider".to_string(), provider.as_str().into());
        self.idempotent_mutation("agentRuntime:fallBackToProvider", args)
            .await
    }

    pub(crate) async fn idempotent_mutation<T: DeserializeOwned>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        for attempt in 0..TRANSPORT_MAX_ATTEMPTS {
            match self.mutation_checked(function, args.clone()).await {
                Ok(value) => return Ok(value),
                Err(MutationFailure::Transport(error)) if attempt + 1 < TRANSPORT_MAX_ATTEMPTS => {
                    tracing::warn!(
                        "{function} transport attempt {} failed; retrying: {error:#}",
                        attempt + 1
                    );
                    sleep(TRANSPORT_INITIAL_RETRY_DELAY * (1 << attempt)).await;
                }
                Err(MutationFailure::Transport(error) | MutationFailure::Functional(error)) => {
                    return Err(error);
                }
            }
        }
        unreachable!("{function} attempts exhausted")
    }

    pub(crate) async fn run_finished(&self, run_id: &str) -> anyhow::Result<bool> {
        self.query_json("agentRuntime:isFinished", self.run_args(run_id))
            .await
    }

    pub(crate) async fn run_finished_subscription(
        &self,
        run_id: &str,
    ) -> anyhow::Result<Subscription> {
        let mut args = self.run_args(run_id);
        self.add_execution_secret(&mut args);
        self.client.subscribe("agentRuntime:isFinished", args).await
    }

    pub(crate) fn decode_run_finished_update(result: FunctionResult) -> anyhow::Result<bool> {
        decode_function_result(result, "agentRuntime:isFinished")
    }

    pub(crate) async fn subscribe(
        &self,
        function: &str,
        mut args: BTreeMap<String, Value>,
    ) -> anyhow::Result<Subscription> {
        self.add_execution_secret(&mut args);
        self.client.subscribe(function, args).await
    }

    pub(crate) fn decode_subscription_update<T: for<'de> Deserialize<'de>>(
        result: FunctionResult,
        function: &str,
    ) -> anyhow::Result<T> {
        decode_function_result(result, function)
    }

    pub(crate) async fn finalize_run(
        &self,
        run_id: &str,
        claim_id: &str,
        status: RunStatus,
        error: Option<&anyhow::Error>,
        analytics_summary: Option<&crate::analytics::RunAnalyticsSummary>,
    ) -> anyhow::Result<bool> {
        let mut args = self.run_args(run_id);
        args.insert("expectedClaimId".to_string(), claim_id.to_string().into());
        let last_error = error.map(ToString::to_string);
        self.finalize_executor_run(args, status, last_error.as_deref(), analytics_summary)
            .await
    }

    pub(crate) async fn finalize_queued_run(
        &self,
        run_id: &str,
        status: RunStatus,
        last_error: Option<&str>,
    ) -> anyhow::Result<bool> {
        let mut args = self.run_args(run_id);
        args.insert(
            "expectedStatus".to_string(),
            RunStatus::Queued.as_str().into(),
        );
        self.finalize_executor_run(args, status, last_error, None)
            .await
    }

    async fn finalize_executor_run(
        &self,
        mut args: BTreeMap<String, Value>,
        status: RunStatus,
        last_error: Option<&str>,
        analytics_summary: Option<&crate::analytics::RunAnalyticsSummary>,
    ) -> anyhow::Result<bool> {
        args.insert("status".to_string(), status.as_str().into());
        if let Some(last_error) = last_error {
            args.insert("lastError".to_string(), last_error.to_string().into());
        }
        if let Some(summary) = analytics_summary {
            let mut object = BTreeMap::new();
            object.insert(
                "turns".to_string(),
                Value::Float64(f64::from(summary.turns)),
            );
            object.insert(
                "toolCalls".to_string(),
                Value::Float64(f64::from(summary.tool_calls)),
            );
            if let Some(cost_usd) = summary.cost_usd {
                object.insert("costUsd".to_string(), Value::Float64(cost_usd));
            }
            object.insert(
                "inputTokens".to_string(),
                Value::Float64(summary.input_tokens as f64),
            );
            object.insert(
                "outputTokens".to_string(),
                Value::Float64(summary.output_tokens as f64),
            );
            object.insert(
                "cacheReadTokens".to_string(),
                Value::Float64(summary.cache_read_tokens as f64),
            );
            args.insert("analyticsSummary".to_string(), Value::Object(object));
        }
        self.finalize_mutation("agentRuntime:finalizeExecutorRun", args)
            .await
    }

    async fn finalize_mutation(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<bool> {
        #[derive(Deserialize)]
        struct Response {
            accepted: bool,
            outcome: Option<crate::RunOutcome>,
        }
        let response: Response = self.mutation_json(function, args).await?;
        if let (Some(output), Some(outcome)) = (&self.output, response.outcome) {
            output.finalized(outcome, response.accepted);
        }
        Ok(response.accepted)
    }

    fn run_args(&self, run_id: &str) -> BTreeMap<String, Value> {
        let mut args = BTreeMap::new();
        args.insert("runId".to_string(), run_id.to_string().into());
        args
    }

    pub(crate) fn execution_secret(&self) -> &str {
        &self.execution_secret
    }

    pub(crate) fn http_action_url(&self, path: &str) -> String {
        self.client.http_action_url(path)
    }

    fn add_execution_secret(&self, args: &mut BTreeMap<String, Value>) {
        args.insert(
            "executionSecret".to_string(),
            self.execution_secret.clone().into(),
        );
    }

    fn run_args_with_claim(&self, run_id: &str, claim_id: &str) -> BTreeMap<String, Value> {
        let mut args = self.run_args(run_id);
        args.insert("claimId".to_string(), claim_id.to_string().into());
        args
    }
}

fn string_array(ids: &[String]) -> Value {
    Value::Array(ids.iter().cloned().map(Value::from).collect())
}

pub(crate) fn blob_arg(blob: &TranscriptBlob) -> Value {
    Value::Object(BTreeMap::from([
        ("sha256".to_string(), blob.sha256.clone().into()),
        ("size".to_string(), Value::Float64(blob.size as f64)),
    ]))
}

#[cfg(test)]
mod output_tests;
