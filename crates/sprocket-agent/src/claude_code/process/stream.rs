use std::collections::{BTreeMap, HashMap, HashSet};

use rig::completion::Usage;
use rig::json_utils::Lenient;
use rmcp::model::Tool;
use serde_json::{Map, Value, json};

use super::ClaudeCodeCli;
use crate::cli_session::Cli;
use crate::usage::{CLAUDE_FINAL_USAGE, CLAUDE_INTERNAL_USAGE};

/// A Rig completion spans any requests Claude handles on its own until Sprocket
/// needs to answer a tool call or Claude finishes the reply.
pub(super) struct Stream {
    tools: HashSet<String>,
    stage: Stage,
    blocks: u64,
    internal_usage: Usage,
}

enum Stage {
    Idle,
    Streaming(Request),
    Pending(Value),
}

#[derive(Default)]
struct Request {
    usage: Map<String, Value>,
    blocks: HashMap<u64, u64>,
    tool_frames: BTreeMap<u64, Vec<Value>>,
}

impl Stream {
    pub(super) fn new(tools: &[Tool]) -> Self {
        Self {
            tools: tools.iter().map(|tool| tool.name.to_string()).collect(),
            stage: Stage::Idle,
            blocks: 0,
            internal_usage: Usage::default(),
        }
    }

    fn reset(&mut self) {
        self.stage = Stage::Idle;
        self.blocks = 0;
        self.internal_usage = Usage::default();
    }

    pub(super) fn finish_turn(&mut self, succeeded: bool, error: &mut Value) -> Option<Value> {
        let pending = std::mem::replace(&mut self.stage, Stage::Idle);
        let reply = match pending {
            Stage::Pending(mut event)
                if succeeded && event["delta"]["stop_reason"] != "tool_use" =>
            {
                self.attach_internal_usage(&mut event["delta"]);
                Some(event)
            }
            // The final request alone decides the long-context band, so keep it
            // apart from the earlier requests' totals.
            Stage::Pending(event) => {
                attach_final_usage(error, usage_from_wire(&event["usage"]));
                None
            }
            Stage::Streaming(request) => {
                attach_final_usage(error, usage_from_wire(&Value::Object(request.usage)));
                None
            }
            Stage::Idle => None,
        };
        if reply.is_none() {
            self.attach_internal_usage(error);
        }
        self.reset();
        reply
    }

    pub(super) fn push(&mut self, event: Value, mut emit: impl FnMut(Value)) {
        if let Some(event) = self.decode(event, &mut emit) {
            emit(event);
        }
    }

    fn decode(&mut self, mut event: Value, emit: &mut impl FnMut(Value)) -> Option<Value> {
        match event["type"].as_str()? {
            "message_start" => {
                let mut request = Request::default();
                // Only the last request sizes the context. Don't let Rig fall back to the
                // first request's counters if there is an internal retry.
                request.update_usage(event["message"]["usage"].take());
                match std::mem::replace(&mut self.stage, Stage::Streaming(request)) {
                    Stage::Idle => {}
                    Stage::Pending(event) => {
                        self.internal_usage += usage_from_wire(&event["usage"]);
                        return None;
                    }
                    Stage::Streaming(_) => return None,
                }
            }
            "content_block_start" => {
                let Stage::Streaming(request) = &mut self.stage else {
                    return None;
                };
                let index = event["index"].as_u64()?;
                let block = &mut event["content_block"];
                let is_tool = block["type"] == "tool_use";
                if is_tool {
                    let name = block["name"]
                        .as_str()?
                        .strip_prefix(ClaudeCodeCli::TOOL_PREFIX)?;
                    if !self.tools.contains(name) {
                        return None;
                    }
                    block["name"] = Value::String(name.to_string());
                }
                let mapped = self.blocks;
                self.blocks += 1;
                request.blocks.insert(index, mapped);
                event["index"] = json!(mapped);
                if is_tool {
                    request.tool_frames.insert(mapped, vec![event]);
                    return None;
                }
            }
            "content_block_delta" | "content_block_stop" => {
                let index = event["index"].as_u64()?;
                let Stage::Streaming(request) = &mut self.stage else {
                    return None;
                };
                let mapped = request.blocks.get(&index)?;
                event["index"] = json!(mapped);
                if let Some(frames) = request.tool_frames.get_mut(mapped) {
                    frames.push(event);
                    return None;
                }
            }
            "message_delta" => {
                let Stage::Streaming(request) = &mut self.stage else {
                    return None;
                };
                request.update_usage(event["usage"].take());
                let tool_use = event["delta"]["stop_reason"].as_str()? == "tool_use";
                event["usage"] = Value::Object(std::mem::take(&mut request.usage));
                // A retried request must not leave executable calls in Rig's reply.
                if !tool_use || request.tool_frames.is_empty() {
                    self.stage = Stage::Pending(event);
                    return None;
                }
                for frame in std::mem::take(&mut request.tool_frames)
                    .into_values()
                    .flatten()
                {
                    emit(frame);
                }
                self.attach_internal_usage(&mut event["delta"]);
                self.reset();
            }
            // The terminal delta ends Rig's stream. A native message_stop can
            // arrive after the next Rig completion already started.
            "message_stop" => return None,
            _ => {}
        }
        Some(event)
    }

    fn attach_internal_usage(&self, target: &mut Value) {
        if self.internal_usage.is_reported() {
            target[CLAUDE_INTERNAL_USAGE] = json!(self.internal_usage);
        }
    }
}

impl Request {
    fn update_usage(&mut self, usage: Value) {
        if let Value::Object(usage) = usage {
            for (key, value) in usage {
                // Rig treats null counters and a zero delta input count as omitted.
                if value.is_null()
                    || (key == "input_tokens"
                        && value.as_u64_lenient() == Some(0)
                        && self
                            .usage
                            .get(&key)
                            .and_then(Lenient::as_u64_lenient)
                            .is_some())
                {
                    continue;
                }
                self.usage.insert(key, value);
            }
        }
    }
}

fn attach_final_usage(error: &mut Value, usage: Usage) {
    if usage.is_reported() {
        error[CLAUDE_FINAL_USAGE] = json!(usage);
    }
}

fn usage_from_wire(raw: &Value) -> Usage {
    let read = raw["cache_read_input_tokens"].as_u64_lenient();
    let written = raw["cache_creation_input_tokens"].as_u64_lenient();
    let input = raw["input_tokens"].as_u64_lenient().map(|uncached| {
        uncached
            .saturating_add(read.unwrap_or(0))
            .saturating_add(written.unwrap_or(0))
    });
    let output = raw["output_tokens"].as_u64_lenient();
    let mut usage = Usage::default();
    usage.input_tokens = input;
    usage.output_tokens = output;
    usage.total_tokens = input
        .zip(output)
        .map(|(input, output)| input.saturating_add(output));
    usage.cached_input_tokens = read;
    usage.cache_creation_input_tokens = written;
    usage.reasoning_tokens = raw["output_tokens_details"]["thinking_tokens"].as_u64_lenient();
    usage
}
