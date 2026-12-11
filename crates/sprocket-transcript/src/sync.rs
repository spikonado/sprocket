use serde::Deserialize;
use serde::Deserializer;
use sprocket_convex::{deserialize_convex_u32, deserialize_convex_u64};

use super::types::{
    HiddenPromptKind, LegacyWork, TranscriptAttachmentMeta, TranscriptCompletionBody,
    TranscriptPart, TranscriptPartKind, TranscriptPromptBody, TranscriptState, TranscriptToolBody,
};
use crate::blobs::{StoredPart, TranscriptBlob};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTranscriptState {
    pub thread_id: String,
    #[serde(deserialize_with = "deserialize_convex_u32")]
    pub total_parts: u32,
    #[serde(deserialize_with = "deserialize_convex_u32")]
    pub history_from_number: u32,
    #[serde(default)]
    pub context_summary: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_convex_i64")]
    pub reasoning_stripped_through_part_number: Option<i64>,
}

impl RemoteTranscriptState {
    pub fn to_state(&self, thread_id: &str) -> anyhow::Result<TranscriptState> {
        anyhow::ensure!(
            self.thread_id == thread_id,
            "transcript state belongs to another thread"
        );
        Ok(TranscriptState {
            remote_total_parts: self.total_parts,
            history_from_number: self.history_from_number,
            context_summary: self.context_summary.clone(),
            reasoning_stripped_through_part_number: self.reasoning_stripped_through_part_number,
        })
    }
}

fn deserialize_optional_convex_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let Some(value) = Option::<f64>::deserialize(deserializer)? else {
        return Ok(None);
    };
    if !value.is_finite() || value.fract() != 0.0 {
        return Err(serde::de::Error::custom(format!(
            "expected an integer-compatible Convex number, got {value}"
        )));
    }
    Ok(Some(value as i64))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemotePartsResult {
    parts: Vec<StoredPart>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteTranscriptPart {
    #[serde(deserialize_with = "deserialize_convex_u32")]
    number: u32,
    source_key: String,
    kind: String,
    run_id: String,
    #[serde(default)]
    work: LegacyWork,
    #[serde(
        rename = "_creationTime",
        default,
        deserialize_with = "deserialize_creation_time"
    )]
    created_at: Option<u64>,
    prompt: Option<RemotePrompt>,
    completion: Option<TranscriptCompletionBody>,
    tool: Option<TranscriptToolBody>,
    blob: Option<TranscriptBlob>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemotePrompt {
    text: String,
    image_uploads: Vec<RemoteAttachment>,
    #[serde(default)]
    hidden: Option<HiddenPromptKind>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAttachment {
    name: String,
    media_type: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    size: u64,
    #[serde(default)]
    file_id: Option<String>,
}

fn deserialize_creation_time<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<f64>::deserialize(deserializer)?
        .map(|value| {
            if !value.is_finite() || value < 0.0 || value >= u64::MAX as f64 {
                return Err(serde::de::Error::custom("invalid transcript creation time"));
            }
            // Convex creation times can include fractional milliseconds.
            Ok(value as u64)
        })
        .transpose()
}

impl From<RemotePrompt> for TranscriptPromptBody {
    fn from(prompt: RemotePrompt) -> Self {
        Self {
            text: prompt.text,
            image_uploads: prompt
                .image_uploads
                .into_iter()
                .map(|upload| TranscriptAttachmentMeta {
                    name: upload.name,
                    media_type: upload.media_type,
                    size: upload.size,
                    file_id: upload.file_id,
                    local_path: None,
                })
                .collect(),
            hidden: prompt.hidden,
        }
    }
}

pub fn deserialize_remote_prompt<'de, D>(
    deserializer: D,
) -> Result<Option<TranscriptPromptBody>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Option::<RemotePrompt>::deserialize(deserializer)?.map(TranscriptPromptBody::from))
}

impl TryFrom<RemoteTranscriptPart> for StoredPart {
    type Error = anyhow::Error;

    fn try_from(part: RemoteTranscriptPart) -> anyhow::Result<Self> {
        let kind = match part.kind.as_str() {
            "prompt" => TranscriptPartKind::Prompt,
            "completion" => TranscriptPartKind::Completion,
            "tool" => TranscriptPartKind::Tool,
            other => anyhow::bail!("unknown transcript part kind {other}"),
        };
        let mut local = TranscriptPart {
            number: part.number,
            source_key: part.source_key,
            kind,
            run_id: part.run_id,
            created_at: part.created_at,
            prompt: part.prompt.map(TranscriptPromptBody::from),
            completion: part.completion,
            tool: part.tool,
        };
        part.work.move_tool_invocations(local.completion.as_mut());
        Ok(Self {
            part: local,
            blob: part.blob,
        })
    }
}

pub fn parse_remote_page(
    value: serde_json::Value,
    thread_id: &str,
) -> anyhow::Result<Vec<StoredPart>> {
    anyhow::ensure!(
        value.get("threadId").and_then(serde_json::Value::as_str) == Some(thread_id),
        "transcript page belongs to another thread"
    );
    Ok(serde_json::from_value::<RemotePartsResult>(value)?.parts)
}

#[cfg(test)]
mod tests;
