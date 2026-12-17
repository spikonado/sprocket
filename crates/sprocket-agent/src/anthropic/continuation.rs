use futures::stream::{self, BoxStream};
use futures::{StreamExt, TryStreamExt};
use rig::ProviderError;
use rig::completion::Usage;
use rig::driver::{Exchange, Opened, Opening};
use rig::http_client::DynHttpClient;
use rig::providers::anthropic::streaming::{MessagesDecoder, MessagesDocument};
use rig::providers::anthropic::{Messages, Quirks};
use rig::wire::document::Reassemble;
use rig::wire::{Body, Decoder, Encoded, Mode, WireEvent, WireFrame};
use serde_json::{Value, json};

use super::ClaudeMessages;
use crate::usage::{CLAUDE_INTERNAL_USAGE, anthropic_usage};

pub(super) const MAX_CONTINUATIONS: usize = 5;

#[derive(Clone)]
pub(super) struct Transport(pub DynHttpClient);

type Frames = BoxStream<'static, Result<WireFrame, ProviderError>>;

impl rig::driver::Transport<ClaudeMessages> for Transport {
    fn send(
        &self,
        (payload, server_tools): (Encoded, bool),
        exchange: Exchange,
    ) -> Opening<WireFrame> {
        let send = <DynHttpClient as rig::driver::Transport<Messages>>::send;
        if !server_tools {
            return send(&self.0, payload, exchange);
        }

        let (mut parts, Body::Bytes(body)) = payload.request.into_parts() else {
            return Opening::failed(ProviderError::request("Expected a JSON Messages request"));
        };
        parts.headers.remove(http::header::CONTENT_LENGTH);
        let http = self.0.clone();
        let mode = exchange.mode;
        let open = move |body: Vec<u8>| {
            let request = http::Request::from_parts(parts.clone(), Body::Bytes(body));
            send(&http, Encoded { request, ..payload }, exchange.clone())
        };
        Opening::new(async move {
            let (opened, frames) = split_frames(open(body.clone()).await?);
            let turn = Turn {
                open,
                frames,
                body,
                continuations: 0,
                paused_usage: Usage::default(),
                decoder: MessagesDecoder::new(Quirks::anthropic()),
                document: MessagesDocument::default(),
            };
            if mode == Mode::Streaming {
                return Ok(opened.map_frames(|_| stream::try_unfold(turn, Turn::next)));
            }
            // Rig otherwise uses the first HTTP body's document even after a continuation.
            let (frame, _) = turn.next().await?.ok_or(ProviderError::Truncated)?;
            let raw = serde_json::from_str(&frame.as_str())?;
            Ok(opened
                .with_document(raw)
                .map_frames(|_| stream::iter([Ok(frame)])))
        })
    }
}

fn split_frames(opened: Opened<WireFrame>) -> (Opened<WireFrame>, Frames) {
    let mut frames = stream::empty().boxed();
    let opened = opened.map_frames(|stream| {
        frames = stream;
        stream::empty()
    });
    (opened, frames)
}

struct Turn<F> {
    open: F,
    frames: Frames,
    body: Vec<u8>,
    continuations: usize,
    paused_usage: Usage,
    decoder: MessagesDecoder,
    document: MessagesDocument,
}

#[expect(
    clippy::result_large_err,
    reason = "Rig's stream requires ProviderError"
)]
impl<F: Fn(Vec<u8>) -> Opening<WireFrame>> Turn<F> {
    async fn next(mut self) -> Result<Option<(WireFrame, Self)>, ProviderError> {
        while let Some(frame) = self.frames.try_next().await? {
            let WireEvent::Known(event) = self.decoder.classify(frame.clone()) else {
                return Ok(Some((frame, self)));
            };
            self.document.absorb(&event);
            let mut fields = event.fields;
            let terminal = match fields["type"].as_str() {
                // Another start looks like a reconnect, so Rig would drop repeated blocks.
                Some("message_start") if self.continuations > 0 => continue,
                Some("message_start" | "message_delta")
                    if !fields["delta"]["stop_reason"].is_string() =>
                {
                    // Only expose the final segment's counters to Rig. Otherwise it falls
                    // back to earlier cache counts when the final request omits them.
                    let source = if fields["type"] == "message_start" {
                        &mut fields["message"]
                    } else {
                        &mut fields
                    };
                    if let Some(source) = source.as_object_mut() {
                        source.remove("usage");
                    }
                    return Ok(Some((WireFrame::Text(fields.to_string()), self)));
                }
                Some("message_delta") => &mut fields["delta"],
                Some("message") => &mut fields,
                _ => return Ok(Some((frame, self))),
            };
            let mut message = std::mem::take(&mut self.document).finish();
            if terminal["stop_reason"] == "pause_turn" {
                // Rig treats pause_turn as Stop. Replace the stream before it sees that frame.
                self.paused_usage += anthropic_usage(&message["usage"]);
                self.resume(message).await?;
                continue;
            }
            if self.paused_usage.is_reported() {
                terminal[CLAUDE_INTERNAL_USAGE] = json!(self.paused_usage);
            }
            if fields["type"] == "message_delta" {
                fields["usage"] = message["usage"].take();
            }
            return Ok(Some((WireFrame::Text(fields.to_string()), self)));
        }
        Ok(None)
    }

    async fn resume(&mut self, mut message: Value) -> Result<(), ProviderError> {
        if self.continuations == MAX_CONTINUATIONS {
            return Err(ProviderError::Response(format!(
                "Anthropic pause_turn exceeded the limit of {MAX_CONTINUATIONS} continuations"
            )));
        }
        let content = message["content"].take();
        if content.as_array().is_none_or(Vec::is_empty) {
            return Err(ProviderError::Response(
                "Anthropic pause_turn without assistant content".into(),
            ));
        }
        let mut request: Value = serde_json::from_slice(&self.body)?;
        let messages = request["messages"]
            .as_array_mut()
            .ok_or_else(|| ProviderError::request("Missing Messages history"))?;
        messages.push(json!({"role": "assistant", "content": content}));
        if let Some(id) = message["container"]["id"].as_str() {
            request["container"] = json!(id);
        }
        self.body = serde_json::to_vec(&request)?;
        self.continuations += 1;
        self.frames = split_frames((self.open)(self.body.clone()).await?).1;
        Ok(())
    }
}
