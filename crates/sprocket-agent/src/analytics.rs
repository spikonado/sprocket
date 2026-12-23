use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use rig::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, DispatchAction, DispatchEvent,
    HookContext, ModelTurnAction, ModelTurnFinished, OutcomeAction, OutcomeEvent,
};
use rig::completion::{FinishReason, PromptError, ToolDefinition};
use rig::effect::{EffectId, EffectKind};
use rig::message::AssistantContent;
use serde::Serialize;
use serde_json::{Map, Value, json};
use sprocket_convex::{ConvexErrorCode, convex_error_code};

use crate::provider::ProviderFailures;
use crate::provider_error::{ClassifiedProviderError, classify_error};
use crate::secret_redaction::redact_secrets;
use crate::stream_recovery::is_provider_failure;
use crate::types::{
    ChatGptConnectionUnavailable, CliUnavailable, CompletionProvider, ContextBudget,
};
use crate::usage::{ModelCallUsage, UsageSource};

#[derive(Clone)]
pub(crate) struct GenerationTracker {
    user_id: String,
    run_id: String,
    thread_id: String,
    initial_provider: CompletionProvider,
    context_budget: ContextBudget,
    session_id: Option<String>,
    client: Option<String>,
    is_subagent: bool,
    state: Arc<Mutex<TrackerState>>,
}

pub(crate) struct GenerationContext<'a> {
    pub(crate) user_id: &'a str,
    pub(crate) run_id: &'a str,
    pub(crate) thread_id: &'a str,
    pub(crate) initial_provider: CompletionProvider,
    pub(crate) context_budget: ContextBudget,
    pub(crate) session_id: Option<&'a str>,
    pub(crate) client: Option<&'a str>,
    pub(crate) is_subagent: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct RunAnalyticsSummary {
    pub(crate) turns: u32,
    pub(crate) tool_calls: u32,
    pub(crate) cost_usd: Option<f64>,
    pub(crate) input_tokens: u64,
    pub(crate) output_tokens: u64,
    pub(crate) cache_read_tokens: u64,
}

#[derive(Default)]
struct RunTotals {
    turns: u32,
    tool_calls: u32,
    cost_usd: f64,
    priced_calls: u32,
    unpriced_calls: u32,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
}

impl RunTotals {
    fn record_call(&mut self, usage: Option<&ModelCallUsage>, cost_usd: Option<f64>) {
        self.turns += 1;
        if let Some(usage) = usage {
            self.input_tokens = self.input_tokens.saturating_add(usage.input_tokens);
            self.output_tokens = self.output_tokens.saturating_add(usage.output_tokens);
            self.cache_read_tokens = self
                .cache_read_tokens
                .saturating_add(usage.cache_read_tokens);
        }
        match cost_usd {
            Some(cost) => {
                self.cost_usd += cost;
                self.priced_calls += 1;
            }
            None => {
                self.unpriced_calls += 1;
            }
        }
    }

    fn summary(&self) -> RunAnalyticsSummary {
        RunAnalyticsSummary {
            turns: self.turns,
            tool_calls: self.tool_calls,
            cost_usd: (self.priced_calls > 0 && self.unpriced_calls == 0).then_some(self.cost_usd),
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cache_read_tokens: self.cache_read_tokens,
        }
    }
}

#[derive(Default)]
struct TrackerState {
    turns: HashMap<usize, PendingModelCall>,
    in_flight_turn: Option<usize>,
    parameter_defaults: HashMap<String, Map<String, Value>>,
    tools: HashMap<EffectId, PendingTool>,
    handoff: Option<PendingHandoff>,
    totals: RunTotals,
}

struct PendingModelCall {
    started_at: Instant,
    first_token_at: Option<Instant>,
    /// Rig streams a call's usage before the hook that sees its content, so the event waits here.
    event: Option<posthog_rs::Event>,
}

struct PendingTool {
    started_at: Instant,
    changed_defaults: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum HandoffTrigger {
    ContextLimit,
    ProviderSwitch,
}

pub(crate) enum HandoffOutcome<'a> {
    Resumed,
    ContinuedWithoutHandoff { reason: &'a str },
    Failed { error: &'a anyhow::Error },
    Cancelled,
}

struct PendingHandoff {
    started_at: Instant,
    writer: Option<(CompletionProvider, String)>,
    model_calls: u32,
    /// `None` once any writing call can't be priced.
    cost_usd: Option<f64>,
    /// Holds the properties known at the start, and is sent on drop if the run future is dropped.
    event: Option<posthog_rs::Event>,
}

impl PendingHandoff {
    fn new(event: posthog_rs::Event) -> Self {
        Self {
            started_at: Instant::now(),
            writer: None,
            model_calls: 0,
            cost_usd: Some(0.0),
            event: Some(event),
        }
    }

    fn record_call(&mut self, call: &ModelCall<'_>) {
        self.writer = Some((call.provider, call.model.to_string()));
        self.model_calls += 1;
        self.cost_usd = self
            .cost_usd
            .zip(call.cost_usd)
            .map(|(sum, cost)| sum + cost);
    }

    fn finish(&mut self, outcome: &HandoffOutcome<'_>) -> Option<posthog_rs::Event> {
        let mut event = self.event.take()?;
        for (key, value) in handoff_properties(self, outcome) {
            let _ = event.insert_prop(key, value);
        }
        Some(event)
    }
}

impl Drop for PendingHandoff {
    fn drop(&mut self) {
        if let Some(event) = self.finish(&HandoffOutcome::Cancelled) {
            posthog_rs::capture(event);
        }
    }
}

// Rig skips the content hook for a turn that ends the run or gets abandoned.
impl Drop for PendingModelCall {
    fn drop(&mut self) {
        if let Some(event) = self.event.take() {
            posthog_rs::capture(event);
        }
    }
}

struct ModelCall<'a> {
    provider: CompletionProvider,
    model: &'a str,
    turn: Option<usize>,
    reasoning_effort: &'a str,
    requested_service_tier: &'a str,
    usage: Option<&'a ModelCallUsage>,
    cost_usd: Option<f64>,
    finish_reason: Option<&'a FinishReason>,
    error: Option<String>,
    classified: Option<ClassifiedProviderError>,
    context_handoff: bool,
    provider_fallback: bool,
}

impl GenerationTracker {
    pub(crate) fn new(context: GenerationContext<'_>) -> Self {
        Self {
            user_id: context.user_id.to_string(),
            run_id: context.run_id.to_string(),
            thread_id: context.thread_id.to_string(),
            initial_provider: context.initial_provider,
            context_budget: context.context_budget,
            session_id: context.session_id.map(str::to_string),
            client: context.client.map(str::to_string),
            is_subagent: context.is_subagent,
            state: Arc::default(),
        }
    }

    pub(crate) fn mark_first_token(&self) {
        if let Ok(mut state) = self.state.lock()
            && let Some(turn) = state.in_flight_turn
            && let Some(pending) = state.turns.get_mut(&turn)
        {
            pending.first_token_at.get_or_insert_with(Instant::now);
        }
    }

    pub(crate) fn summary(&self) -> RunAnalyticsSummary {
        self.state
            .lock()
            .map(|state| state.totals.summary())
            .unwrap_or_default()
    }

    pub(crate) fn capture(
        &self,
        turn: usize,
        source: &UsageSource,
        reasoning_effort: &str,
        context_handoff: bool,
        usage: Option<&ModelCallUsage>,
        finish_reason: Option<&FinishReason>,
    ) {
        let call = ModelCall {
            turn: Some(turn),
            usage,
            cost_usd: usage.and_then(|usage| source.cost_usd(usage)),
            finish_reason,
            ..self.model_call(source, reasoning_effort, context_handoff)
        };
        let mut state = self.state.lock().ok();
        let pending = state.as_mut().and_then(|state| {
            state.totals.record_call(call.usage, call.cost_usd);
            if context_handoff && let Some(handoff) = &mut state.handoff {
                handoff.record_call(&call);
            }
            state.in_flight_turn = None;
            state.turns.remove(&turn)
        });
        let event = self.model_call_event(
            &call,
            pending.as_ref().map(|pending| pending.started_at),
            pending.as_ref().and_then(|pending| pending.first_token_at),
        );
        match (state, pending) {
            (Some(mut state), Some(mut pending)) => {
                pending.event = Some(event);
                state.turns.insert(turn, pending);
            }
            _ => posthog_rs::capture(event),
        }
    }

    /// A failure that is Sprocket's fault goes to error tracking here, even when a retry or
    /// another provider recovers the run.
    pub(crate) fn capture_failure(
        &self,
        source: &UsageSource,
        reasoning_effort: &str,
        context_handoff: bool,
        usage: Option<&ModelCallUsage>,
        error: &PromptError,
    ) {
        let mut call = ModelCall {
            error: Some(redact_secrets(&error.to_string())),
            classified: classify_error(error),
            usage,
            cost_usd: usage.and_then(|usage| source.cost_usd(usage)),
            ..self.model_call(source, reasoning_effort, context_handoff)
        };
        if is_reportable_model_failure(error, call.classified.as_ref()) {
            self.capture_model_failure(&call, error);
        }
        let Some((turn, pending)) = self.state.lock().ok().and_then(|mut state| {
            let turn = state.in_flight_turn.take()?;
            if call.usage.is_some() {
                state.totals.record_call(call.usage, call.cost_usd);
            }
            if context_handoff && let Some(handoff) = &mut state.handoff {
                handoff.record_call(&call);
            }
            Some((turn, state.turns.remove(&turn)?))
        }) else {
            return;
        };
        call.turn = Some(turn);
        posthog_rs::capture(self.model_call_event(
            &call,
            Some(pending.started_at),
            pending.first_token_at,
        ));
    }

    pub(crate) fn start_handoff(&self, trigger: HandoffTrigger, context_tokens: u64) {
        let event = self.event(
            "context_handoff",
            [
                ("trigger", to_json(trigger)),
                ("context_tokens", json!(context_tokens)),
                (
                    "handoff_token_limit",
                    json!(self.context_budget.auto_handoff_token_limit),
                ),
                (
                    "context_window_tokens",
                    json!(self.context_budget.context_window_tokens),
                ),
            ],
        );
        if let Ok(mut state) = self.state.lock() {
            state.handoff = Some(PendingHandoff::new(event));
        }
    }

    /// Does nothing when no handoff is open, so every run exit can call it.
    pub(crate) fn finish_handoff(&self, outcome: HandoffOutcome<'_>) {
        if let Some(event) = self
            .state
            .lock()
            .ok()
            .and_then(|mut state| state.handoff.take()?.finish(&outcome))
        {
            posthog_rs::capture(event);
        }
    }

    fn model_call<'a>(
        &self,
        source: &'a UsageSource,
        reasoning_effort: &'a str,
        context_handoff: bool,
    ) -> ModelCall<'a> {
        ModelCall {
            provider: source.provider,
            model: &source.model,
            turn: None,
            reasoning_effort,
            requested_service_tier: &source.service_tier,
            usage: None,
            cost_usd: None,
            finish_reason: None,
            error: None,
            classified: None,
            context_handoff,
            provider_fallback: source.provider != self.initial_provider,
        }
    }

    fn event<K: Into<String>>(
        &self,
        name: &str,
        properties: impl IntoIterator<Item = (K, Value)>,
    ) -> posthog_rs::Event {
        let mut event = posthog_rs::Event::new(name, self.user_id.as_str());
        let _ = event.insert_prop("run_id", &self.run_id);
        let _ = event.insert_prop("thread_id", &self.thread_id);
        let _ = event.insert_prop("is_subagent", self.is_subagent);
        if let Some(session_id) = &self.session_id {
            let _ = event.insert_prop("$session_id", session_id);
        }
        if let Some(client) = &self.client {
            let _ = event.insert_prop("client", client);
        }
        for (key, value) in properties {
            let _ = event.insert_prop(key, value);
        }
        event
    }

    fn model_call_event(
        &self,
        call: &ModelCall<'_>,
        started_at: Option<Instant>,
        first_token_at: Option<Instant>,
    ) -> posthog_rs::Event {
        self.event(
            "model_call",
            model_call_properties(call, started_at, first_token_at),
        )
    }

    fn capture_model_failure(&self, call: &ModelCall<'_>, error: &PromptError) {
        let exception = ProviderRequestFailed {
            provider: call.provider,
            message: call.error.clone().unwrap_or_default(),
        };
        let mut options = posthog_rs::CaptureExceptionOptions::new()
            .distinct_id(self.user_id.as_str())
            .fingerprint(model_failure_fingerprint(call, error));
        let mut properties = model_call_properties(call, None, None);
        properties.insert("run_id".to_string(), json!(self.run_id));
        properties.insert("thread_id".to_string(), json!(self.thread_id));
        if let Some(session_id) = &self.session_id {
            properties.insert("$session_id".to_string(), json!(session_id));
        }
        for (key, value) in properties {
            match options.property(key, value) {
                Ok(next) => options = next,
                Err(_) => return,
            }
        }
        // Hooks run inside the agent's runtime; a caller without one has nowhere to send it.
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let _ = posthog_rs::capture_exception_with(&exception, options).await;
            });
        }
    }

    fn capture_tool_call(&self, name: &str, pending: PendingTool, event: &OutcomeEvent<'_>) {
        let is_error = event.tool_result().is_none_or(|result| result.is_error());
        let error_kind = is_error.then(|| match event.tool_result() {
            Some(result) => result
                .error()
                .map(|error| error.kind().as_str())
                .unwrap_or("other"),
            None => "dispatch_error",
        });
        let mut properties = Map::new();
        properties.insert("tool".to_string(), json!(name));
        properties.insert(
            "latency_seconds".to_string(),
            json!(pending.started_at.elapsed().as_secs_f64()),
        );
        properties.insert("is_error".to_string(), json!(is_error));
        if let Some(error_kind) = error_kind {
            properties.insert("error_kind".to_string(), json!(error_kind));
        }
        properties.insert(
            "changed_defaults".to_string(),
            json!(pending.changed_defaults),
        );
        posthog_rs::capture(self.event("tool_called", properties));
    }
}

impl AgentHook for GenerationTracker {
    async fn on_completion_call(
        &self,
        _context: &HookContext,
        event: CompletionCallEvent<'_>,
    ) -> CompletionCallAction {
        if let Ok(mut state) = self.state.lock() {
            state.in_flight_turn = Some(event.turn);
            state.turns.insert(
                event.turn,
                PendingModelCall {
                    started_at: Instant::now(),
                    first_token_at: None,
                    event: None,
                },
            );
        }
        CompletionCallAction::Continue
    }

    async fn on_model_turn_finished(
        &self,
        _context: &HookContext,
        turn: ModelTurnFinished<'_>,
    ) -> ModelTurnAction {
        let event = self
            .state
            .lock()
            .ok()
            .and_then(|mut state| state.turns.remove(&turn.turn))
            .and_then(|mut pending| pending.event.take());
        if let Some(mut event) = event {
            let tools = tools_called(turn.content);
            if !tools.is_empty() {
                let _ = event.insert_prop("tool_call_count", tools.len());
                let _ = event.insert_prop("tools_called", tools);
            }
            posthog_rs::capture(event);
        }
        ModelTurnAction::Continue
    }

    async fn on_dispatch(
        &self,
        _context: &HookContext,
        event: DispatchEvent<'_>,
    ) -> DispatchAction {
        let Ok(mut state) = self.state.lock() else {
            return DispatchAction::Proceed;
        };
        if let EffectKind::Completion { request, .. } = event.kind {
            state.parameter_defaults = parameter_defaults(&request.tools);
        } else if let Some(name) = event.tool_name() {
            let changed_defaults = changed_defaults(
                state.parameter_defaults.get(name),
                event.tool_args().unwrap_or_default(),
            );
            state.tools.insert(
                event.id,
                PendingTool {
                    started_at: Instant::now(),
                    changed_defaults,
                },
            );
        }
        DispatchAction::Proceed
    }

    async fn on_outcome(&self, _context: &HookContext, event: OutcomeEvent<'_>) -> OutcomeAction {
        if let Some(name) = event.tool_name()
            && let Some(pending) = self.state.lock().ok().and_then(|mut state| {
                let pending = state.tools.remove(&event.id)?;
                state.totals.tool_calls += 1;
                Some(pending)
            })
        {
            self.capture_tool_call(name, pending, &event);
        }
        OutcomeAction::Proceed
    }
}

fn tools_called(content: &[AssistantContent]) -> Vec<&str> {
    content
        .iter()
        .filter_map(|block| match block {
            AssistantContent::ToolCall(call) => Some(&*call.function.name),
            _ => None,
        })
        .collect()
}

fn parameter_defaults(tools: &[Arc<ToolDefinition>]) -> HashMap<String, Map<String, Value>> {
    tools
        .iter()
        .map(|tool| {
            let defaults = tool.parameters["properties"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(name, schema)| Some((name.clone(), schema.get("default")?.clone())))
                .collect();
            (tool.name.to_string(), defaults)
        })
        .collect()
}

/// Names only, because values such as command input are conversation content.
fn changed_defaults(defaults: Option<&Map<String, Value>>, args: &str) -> Vec<String> {
    let Ok(Value::Object(args)) = serde_json::from_str::<Value>(args) else {
        return Vec::new();
    };
    defaults
        .into_iter()
        .flatten()
        .filter(|(name, default)| args.get(*name).is_some_and(|value| value != *default))
        .map(|(name, _)| name.clone())
        .collect()
}

fn model_call_properties(
    call: &ModelCall<'_>,
    started_at: Option<Instant>,
    first_token_at: Option<Instant>,
) -> Map<String, Value> {
    let mut properties = Map::new();
    let mut set = |key: &str, value: Value| {
        if !value.is_null() {
            properties.insert(key.to_string(), value);
        }
    };
    set("model", json!(call.model));
    set("provider", to_json(call.provider));
    set("turn", json!(call.turn));
    set("reasoning_effort", json!(call.reasoning_effort));
    set("requested_service_tier", json!(call.requested_service_tier));
    if let Some(usage) = call.usage {
        set("served_service_tier", json!(usage.served_service_tier));
        set("input_tokens", json!(usage.input_tokens));
        set("cache_read_tokens", json!(usage.cache_read_tokens));
        set("cache_write_tokens", json!(usage.cache_write_tokens));
        set("output_tokens", json!(usage.output_tokens));
        set("reasoning_tokens", json!(usage.reasoning_tokens));
    }
    set("cost_usd", json!(call.cost_usd));
    set("stop_reason", to_json(call.finish_reason));
    set("is_error", json!(call.error.is_some()));
    set("error", json!(call.error));
    if let Some(classified) = &call.classified {
        set("error_kind", json!(classified.kind.as_str()));
        set("error_code", json!(classified.code));
        set(
            "http_status",
            json!(classified.status.map(|status| status.as_u16())),
        );
    }
    set("provider_fallback", json!(call.provider_fallback));
    set("context_handoff", json!(call.context_handoff));
    if let Some(started_at) = started_at {
        set("latency_seconds", json!(started_at.elapsed().as_secs_f64()));
        if let Some(first_token_at) = first_token_at {
            set(
                "time_to_first_token_seconds",
                json!(
                    first_token_at
                        .saturating_duration_since(started_at)
                        .as_secs_f64()
                ),
            );
        }
    }
    properties
}

fn to_json(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn handoff_properties(
    handoff: &PendingHandoff,
    outcome: &HandoffOutcome<'_>,
) -> Map<String, Value> {
    let (outcome_name, error) = match outcome {
        HandoffOutcome::Resumed => ("resumed", None),
        HandoffOutcome::ContinuedWithoutHandoff { reason } => {
            ("continued_without_handoff", Some(reason.to_string()))
        }
        HandoffOutcome::Failed { error } => ("failed", Some(format!("{error:#}"))),
        HandoffOutcome::Cancelled => ("cancelled", None),
    };
    let (provider, model) = handoff.writer.clone().unzip();
    let properties = [
        ("outcome", json!(outcome_name)),
        ("error", json!(error)),
        ("model_calls", json!(handoff.model_calls)),
        ("cost_usd", json!(handoff.cost_usd)),
        (
            "latency_seconds",
            json!(handoff.started_at.elapsed().as_secs_f64()),
        ),
        ("provider", to_json(provider)),
        ("model", json!(model)),
    ];
    properties
        .into_iter()
        .filter(|(_, value)| !value.is_null())
        .map(|(key, value)| (key.to_string(), value))
        .collect()
}

/// Provider failures that aren't Sprocket's fault are states the user sees in the conversation;
/// `model_call` events count them by `error_kind`. A transport failure Rig may retry is noise.
fn is_reportable_model_failure(
    error: &PromptError,
    classified: Option<&ClassifiedProviderError>,
) -> bool {
    if !is_provider_failure(error) {
        return false;
    }
    match classified {
        Some(classified) => classified.is_sprocket_fault(),
        None => !is_retryable(error),
    }
}

/// Rig retries transport trouble; an unclassified failure it would not retry, such as a reply
/// Sprocket could not parse, is Sprocket's to fix.
fn is_retryable(error: &PromptError) -> bool {
    match error {
        PromptError::Provider(error) => error.is_retryable(),
        PromptError::Report(report) => report.retryable,
        _ => false,
    }
}

/// Groups by what failed, never by message text, which carries reset times and request IDs.
fn model_failure_fingerprint(call: &ModelCall<'_>, error: &PromptError) -> String {
    let cause = match &call.classified {
        Some(classified) => format!(
            "{}/{}",
            classified.kind.as_str(),
            classified.code.as_deref().unwrap_or("-")
        ),
        None => match error {
            PromptError::Provider(error) => format!("{:?}", error.kind()),
            PromptError::Report(report) => format!("{:?}", report.kind),
            _ => "other".to_string(),
        },
    };
    format!("provider_failure/{}/{cause}", call.provider.as_str())
}

/// PostHog names an issue after the captured error's type.
#[derive(Debug)]
struct ProviderRequestFailed {
    provider: CompletionProvider,
    message: String,
}

impl std::fmt::Display for ProviderRequestFailed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.provider.label(), self.message)
    }
}

impl std::error::Error for ProviderRequestFailed {}

/// Whether a failed run points at a Sprocket bug rather than a user or provider state such as
/// an exhausted quota, a missing connection, or a cancelled run. Logs use it to pick their
/// level, so an ERROR line means the same thing as a PostHog exception.
pub fn is_sprocket_run_fault(error: &anyhow::Error) -> bool {
    if let Some(failures) = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<ProviderFailures>())
    {
        return failures.errors().any(is_sprocket_run_fault);
    }
    if matches!(
        convex_error_code(error),
        Some(
            ConvexErrorCode::UsageLimitReached
                | ConvexErrorCode::ProviderNotConfigured
                | ConvexErrorCode::RunCancelled
                | ConvexErrorCode::RunNoLongerActive
                | ConvexErrorCode::CompletionStreamSuperseded
        )
    ) {
        return false;
    }
    if error.chain().any(|cause| {
        cause.is::<ChatGptConnectionUnavailable>()
            || cause.is::<CliUnavailable>()
            || cause
                .downcast_ref::<PromptError>()
                .is_some_and(|error| matches!(error, PromptError::Cancelled { .. }))
    }) {
        return false;
    }
    match error.chain().find_map(classify_error) {
        Some(classified) => classified.is_sprocket_fault(),
        // Matches the model call's own decision, so the log and its report agree.
        None => !error.chain().any(|cause| {
            cause
                .downcast_ref::<PromptError>()
                .is_some_and(|error| is_provider_failure(error) && is_retryable(error))
        }),
    }
}

fn is_model_call_failure(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<PromptError>()
            .is_some_and(is_provider_failure)
    })
}

/// Model call failures were reported as they happened, so a run failure reports only the
/// faults outside them: building a provider, the transcript, Convex, or Sprocket itself.
fn is_reportable_run_failure(error: &anyhow::Error) -> bool {
    if let Some(failures) = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<ProviderFailures>())
    {
        return failures.errors().any(is_reportable_run_failure);
    }
    !is_model_call_failure(error) && is_sprocket_run_fault(error)
}

/// PostHog names an issue after the captured error's static type, which for
/// `dyn Error` is the trait itself, so every run failure would share one name.
#[derive(Debug)]
struct AgentRunFailed<'a>(&'a anyhow::Error);

impl std::fmt::Display for AgentRunFailed<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl std::error::Error for AgentRunFailed<'_> {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        AsRef::<dyn std::error::Error>::as_ref(self.0).source()
    }
}

pub(crate) async fn capture_run_failure(
    error: &anyhow::Error,
    user_id: &str,
    run_id: &str,
    session_id: Option<&str>,
) {
    if !is_reportable_run_failure(error) {
        return;
    }
    let mut options = posthog_rs::CaptureExceptionOptions::new()
        .distinct_id(user_id)
        .property("run_id", run_id);
    if let Some(session_id) = session_id {
        options = options.and_then(|options| options.property("$session_id", session_id));
    }
    let Ok(options) = options else {
        return;
    };
    let _ = posthog_rs::capture_exception_with(&AgentRunFailed(error), options).await;
}

#[cfg(test)]
mod tests;
