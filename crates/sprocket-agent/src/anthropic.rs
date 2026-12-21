use std::sync::Arc;

use rig::completion::{CacheRetention, CompletionRequest, Message, Reasoning};
use rig::error::EncodeError;
use rig::http_client::DynHttpClient;
use rig::operation::Completion;
use rig::providers::anthropic::{Addressing, AnthropicConfig, Messages};
use rig::wire::{Descriptor, Encoded, Mode, Wire, WireFrame};
use rig::{DynModel, Model};
use serde_json::{Map, Value, json};

mod continuation;

/// Claude Code's output cap, for models Rig's catalog doesn't list.
pub(crate) const DEFAULT_MAX_TOKENS: u64 = 128_000;
const ROOT_COMBINATORS: [&str; 3] = ["anyOf", "oneOf", "allOf"];
const VERTEX_ANTHROPIC_VERSION: &str = "vertex-2023-10-16";

pub(crate) fn messages_model(
    wire: Messages,
    instructions: &str,
    cache_write_ttl: Option<&str>,
) -> DynModel<Completion> {
    messages_model_with_headers(wire, instructions, cache_write_ttl, http::HeaderMap::new())
}

/// `headers` go on every request, beside the ones the wire sets.
pub(crate) fn messages_model_with_headers(
    wire: Messages,
    instructions: &str,
    cache_write_ttl: Option<&str>,
    headers: http::HeaderMap,
) -> DynModel<Completion> {
    let mut wire = claude_messages(wire, instructions, cache_write_ttl, None);
    wire.headers = headers;
    Model::new(wire, continuation::Transport(rig::rig_reqwest::shared())).erase()
}

/// `models_url` is the Vertex `publishers/anthropic/models` URL; `http` authenticates.
pub(crate) fn vertex_messages_model(
    models_url: String,
    http: DynHttpClient,
    model: &str,
    instructions: &str,
    cache_write_ttl: Option<&str>,
) -> DynModel<Completion> {
    let mut config = AnthropicConfig::new("").with_version(VERTEX_ANTHROPIC_VERSION);
    config.addressing = Addressing::Url;
    let wire = claude_messages(
        config.completion(model),
        instructions,
        cache_write_ttl,
        Some(models_url),
    );
    Model::new(wire, continuation::Transport(http)).erase()
}

fn claude_messages(
    wire: Messages,
    instructions: &str,
    cache_write_ttl: Option<&str>,
    vertex_models_url: Option<String>,
) -> ClaudeMessages {
    let mut wire = wire.with_prompt_caching();
    wire.default_max_tokens.get_or_insert(DEFAULT_MAX_TOKENS);
    ClaudeMessages {
        wire,
        instructions: instructions.to_string(),
        // Cache writes must match the TTL the catalog prices usage by.
        cache: match cache_write_ttl {
            Some("1h") => CacheRetention::Long,
            _ => CacheRetention::Short,
        },
        vertex_models_url,
        headers: http::HeaderMap::new(),
    }
}

#[derive(Clone)]
struct ClaudeMessages {
    wire: Messages,
    instructions: String,
    cache: CacheRetention,
    vertex_models_url: Option<String>,
    headers: http::HeaderMap,
}

impl ClaudeMessages {
    /// Whether Rig sends `thinking: {type: "adaptive"}` for an effort level. Models the catalog
    /// doesn't list get the newest shape. A `display` field sent without that `type` fails with
    /// `thinking.type: Field required`.
    fn thinks_adaptively(&self) -> bool {
        self.wire
            .describe()
            .spec()
            .is_none_or(|spec| spec.reasoning.supported() && spec.compat.adaptive_thinking)
    }
}

impl Wire for ClaudeMessages {
    type Op = Completion;
    type Payload = (Encoded, bool);
    type Frame = WireFrame;
    type Event = <Messages as Wire>::Event;
    type Decoder<'id> = <Messages as Wire>::Decoder<'id>;
    type Reassembler = <Messages as Wire>::Reassembler;

    fn describe(&self) -> Descriptor<'_> {
        self.wire.describe()
    }

    #[expect(clippy::result_large_err, reason = "rig's EncodeError")]
    fn encode(
        &self,
        mut request: CompletionRequest,
        mode: Mode,
    ) -> Result<Self::Payload, EncodeError> {
        request
            .chat_history
            .insert(0, Arc::new(Message::system(self.instructions.clone())));
        request.options = std::mem::take(&mut request.options).cache(self.cache);
        if matches!(request.options.reasoning, Some(Reasoning::Effort(_)))
            && self.thinks_adaptively()
        {
            // Claude omits thinking text unless asked for a summary.
            let params = request
                .additional_params
                .get_or_insert_with(|| json!({}))
                .as_object_mut()
                .ok_or_else(|| {
                    EncodeError::request("Messages parameters must be a JSON object.")
                })?;
            if let Value::Object(thinking) = params.entry("thinking").or_insert_with(|| json!({})) {
                thinking.insert("display".to_string(), json!("summarized"));
            }
        }
        for tool in &mut request.tools {
            if let Some(parameters) = claude_tool_schema(&tool.parameters) {
                Arc::make_mut(tool).parameters = parameters;
            }
        }
        // Only server tools can pause a turn. Don't retain a second copy of other prompts.
        let server_tools = request
            .additional_params
            .as_ref()
            .is_some_and(|params| params.get("tools").is_some());
        let Some(models_url) = &self.vertex_models_url else {
            let mut encoded = self.wire.encode(request, mode)?;
            encoded.request.headers_mut().extend(self.headers.clone());
            return Ok((encoded, server_tools));
        };
        let encoded = self.wire.encode_with(request, mode, |prepared| {
            let verb = match mode {
                Mode::Unary => "rawPredict",
                Mode::Streaming => "streamRawPredict",
            };
            let mut builder =
                http::Request::post(format!("{models_url}/{}:{verb}", prepared.model))
                    .header(http::header::CONTENT_TYPE, "application/json");
            if !prepared.betas.is_empty() {
                builder = builder.header("anthropic-beta", prepared.betas.join(","));
            }
            Ok(builder.body(prepared.body.into_body())?)
        })?;
        Ok((encoded, server_tools))
    }

    fn decoder<'id>(&self) -> Self::Decoder<'id> {
        self.wire.decoder()
    }
}

/// Claude rejects root combinators. Double negation keeps their validation unchanged.
pub(crate) fn claude_tool_schema(schema: &Value) -> Option<Value> {
    let schema = schema.as_object()?;
    if !ROOT_COMBINATORS.iter().any(|key| schema.contains_key(*key)) {
        return None;
    }
    let (constraints, mut root): (Map<String, Value>, Map<String, Value>) = schema
        .clone()
        .into_iter()
        .partition(|(key, _)| key == "not" || ROOT_COMBINATORS.contains(&key.as_str()));
    root.insert("not".to_string(), json!({ "not": constraints }));
    Some(Value::Object(root))
}

#[cfg(test)]
mod tests;
