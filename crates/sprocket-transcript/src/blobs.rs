use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Context;
use futures::{StreamExt, TryStreamExt};
use serde::Deserialize;
use serde_json::{Map, Value as JsonValue};
use sha2::{Digest, Sha256};

use crate::types::{TranscriptPart, TranscriptPartKind};

/// Smaller bodies stay inline in Convex: half of all parts, holding about 6% of the bytes.
pub const INLINE_BODY_LIMIT: usize = 1024;

const DOWNLOAD_CONCURRENCY: usize = 16;

/// A part body in R2. Its JSON merges into the part: `{ items }` for a completion or
/// `{ output }` for a tool result.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct TranscriptBlob {
    pub sha256: String,
    #[serde(deserialize_with = "sprocket_convex::deserialize_convex_u64")]
    pub size: u64,
}

/// A part as Convex stores it, before its R2 body is merged in.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(try_from = "crate::sync::RemoteTranscriptPart")]
pub struct StoredPart {
    pub part: TranscriptPart,
    pub blob: Option<TranscriptBlob>,
}

pub struct EncodedBody {
    pub blob: TranscriptBlob,
    body: Map<String, JsonValue>,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
pub struct BlobUpload {
    url: String,
    headers: BTreeMap<String, String>,
}

/// Returns `None` for a body small enough to stay inline.
pub fn encode(body: Map<String, JsonValue>) -> Option<EncodedBody> {
    let bytes = serde_json::to_vec(&body).expect("JSON values serialize");
    if bytes.len() < INLINE_BODY_LIMIT {
        return None;
    }
    let blob = TranscriptBlob {
        sha256: hex::encode(Sha256::digest(&bytes)),
        size: bytes.len() as u64,
    };
    Some(EncodedBody { blob, body, bytes })
}

fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()
            .expect("the transcript body HTTP client builds")
    })
}

pub async fn upload(upload: BlobUpload, body: &EncodedBody) -> anyhow::Result<()> {
    let mut request = http().put(upload.url).body(body.bytes.clone());
    for (name, value) in upload.headers {
        request = request.header(name, value);
    }
    request
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(reqwest::Error::without_url)
        .context("transcript body upload failed")?;
    Ok(())
}

async fn download(
    blob: TranscriptBlob,
    url: String,
) -> anyhow::Result<(String, Map<String, JsonValue>)> {
    let bytes = http()
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(reqwest::Error::without_url)
        .context("transcript body download failed")?
        .bytes()
        .await
        .map_err(reqwest::Error::without_url)?;
    anyhow::ensure!(
        hex::encode(Sha256::digest(&bytes)) == blob.sha256,
        "transcript body {} does not match its hash",
        blob.sha256
    );
    Ok((blob.sha256, serde_json::from_slice(&bytes)?))
}

fn merge(part: &mut TranscriptPart, mut body: Map<String, JsonValue>) -> anyhow::Result<()> {
    match part.kind {
        TranscriptPartKind::Completion => {
            part.completion = Some(serde_json::from_value(JsonValue::Object(body))?);
        }
        TranscriptPartKind::Tool => {
            part.tool
                .as_mut()
                .context("tool part has no tool body")?
                .output = body.remove("output");
        }
        TranscriptPartKind::Prompt => anyhow::bail!("prompt parts have no R2 body"),
    }
    Ok(())
}

/// Returns the part with `known` merged in, or `None` when its body is some other blob.
pub fn with_known_body(
    StoredPart { mut part, blob }: StoredPart,
    known: Option<&EncodedBody>,
) -> anyhow::Result<Option<TranscriptPart>> {
    match (blob, known) {
        (None, _) => Ok(Some(part)),
        (Some(blob), Some(known)) if blob == known.blob => {
            merge(&mut part, known.body.clone())?;
            Ok(Some(part))
        }
        (Some(_), _) => Ok(None),
    }
}

/// Merges R2 bodies into parts. `urls` signs a download for each hash, in order.
pub async fn hydrate<F, Fut>(parts: Vec<StoredPart>, urls: F) -> anyhow::Result<Vec<TranscriptPart>>
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: Future<Output = anyhow::Result<Vec<String>>>,
{
    let missing: Vec<TranscriptBlob> = parts
        .iter()
        .filter_map(|stored| stored.blob.as_ref())
        .map(|blob| (&blob.sha256, blob))
        .collect::<BTreeMap<_, _>>()
        .into_values()
        .cloned()
        .collect();
    let mut bodies = HashMap::new();
    if !missing.is_empty() {
        let urls = urls(missing.iter().map(|blob| blob.sha256.clone()).collect()).await?;
        anyhow::ensure!(urls.len() == missing.len(), "missing transcript body URLs");
        bodies = futures::stream::iter(missing.into_iter().zip(urls))
            .map(|(blob, url)| download(blob, url))
            .buffer_unordered(DOWNLOAD_CONCURRENCY)
            .try_collect()
            .await?;
    }
    parts
        .into_iter()
        .map(|StoredPart { mut part, blob }| {
            if let Some(blob) = blob {
                let body = bodies
                    .get(&blob.sha256)
                    .cloned()
                    .context("transcript body was not downloaded")?;
                merge(&mut part, body)?;
            }
            Ok(part)
        })
        .collect()
}

#[cfg(test)]
mod tests;
