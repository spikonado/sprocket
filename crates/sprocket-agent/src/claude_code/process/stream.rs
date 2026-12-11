use std::collections::{HashMap, HashSet};

use rig::completion::Usage;
use rmcp::model::Tool;
use serde_json::{Map, Value, json};

use super::ClaudeCodeCli;
use crate::cli_session::Cli;
use crate::usage::CLAUDE_INTERNAL_USAGE;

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
    sprocket_tools: bool,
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
            Stage::Pending(event) => {
                self.internal_usage += usage_from_wire(&event["usage"]);
                None
            }
            _ => None,
        };
        if reply.is_none() {
            self.attach_internal_usage(error);
        }
        self.reset();
        reply
    }

    pub(super) fn push(&mut self, mut event: Value) -> Option<Value> {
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
                if block["type"] == "tool_use" {
                    let name = block["name"]
                        .as_str()?
                        .strip_prefix(ClaudeCodeCli::TOOL_PREFIX)?;
                    if !self.tools.contains(name) {
                        return None;
                    }
                    block["name"] = Value::String(name.to_string());
                    request.sprocket_tools = true;
                }
                request.blocks.insert(index, self.blocks);
                event["index"] = json!(self.blocks);
                self.blocks += 1;
            }
            "content_block_delta" | "content_block_stop" => {
                let index = event["index"].as_u64()?;
                let Stage::Streaming(request) = &self.stage else {
                    return None;
                };
                event["index"] = json!(request.blocks.get(&index)?);
            }
            "message_delta" => {
                let Stage::Streaming(request) = &mut self.stage else {
                    return None;
                };
                request.update_usage(event["usage"].take());
                let reason = event["delta"]["stop_reason"].as_str()?;
                event["usage"] = Value::Object(std::mem::take(&mut request.usage));
                // Claude can retry even a max_tokens stop. Only release a terminal
                // event before result when the CLI is waiting for Sprocket's tools.
                if reason != "tool_use" || !request.sprocket_tools {
                    self.stage = Stage::Pending(event);
                    return None;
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
            self.usage.extend(usage);
        }
    }
}

fn usage_from_wire(raw: &Value) -> Usage {
    let read = raw["cache_read_input_tokens"].as_u64();
    let written = raw["cache_creation_input_tokens"].as_u64();
    let input = raw["input_tokens"].as_u64().map(|uncached| {
        uncached
            .saturating_add(read.unwrap_or(0))
            .saturating_add(written.unwrap_or(0))
    });
    let output = raw["output_tokens"].as_u64();
    let mut usage = Usage::default();
    usage.input_tokens = input;
    usage.output_tokens = output;
    usage.total_tokens = input
        .zip(output)
        .map(|(input, output)| input.saturating_add(output));
    usage.cached_input_tokens = read;
    usage.cache_creation_input_tokens = written;
    usage.reasoning_tokens = raw["output_tokens_details"]["thinking_tokens"].as_u64();
    usage
}
