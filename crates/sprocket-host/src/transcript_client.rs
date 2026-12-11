use std::collections::BTreeMap;
use std::time::Duration;

use anyhow::Context;
use convex::Value;
use sprocket_convex::{
    AuthTokenFetcher, Client as ConvexClient, Subscription, decode_labeled_function_result,
};
use tokio::time::sleep;

pub const THREAD_NOT_FOUND: &str = "Thread not found.";

#[derive(Clone)]
pub struct UserConvexClient {
    client: ConvexClient,
}

impl UserConvexClient {
    pub async fn subscribe(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<Subscription> {
        self.client.subscribe(function, args).await
    }

    pub async fn transcript_parts_page(
        &self,
        thread_id: &str,
        start: u32,
        end: u32,
    ) -> anyhow::Result<Vec<sprocket_transcript::TranscriptPart>> {
        let mut args = thread_id_args(thread_id);
        args.insert("start".into(), Value::Float64(f64::from(start)));
        args.insert("end".into(), Value::Float64(f64::from(end)));
        args.insert("order".into(), "desc".to_owned().into());
        args.insert("blobs".into(), true.into());
        let page: Option<serde_json::Value> =
            self.query_json("transcript:getPartsPage", args).await?;
        let parts =
            sprocket_transcript::parse_remote_page(page.context(THREAD_NOT_FOUND)?, thread_id)?;
        sprocket_transcript::blobs::hydrate(parts, |sha256s| async move {
            let mut args = thread_id_args(thread_id);
            args.insert(
                "sha256s".into(),
                Value::Array(sha256s.into_iter().map(Value::from).collect()),
            );
            self.mutation_json("transcriptBlobs:downloadUrlsForThread", args)
                .await
        })
        .await
    }

    pub async fn transcript_total_parts(&self, thread_id: &str) -> anyhow::Result<u32> {
        let state: Option<sprocket_transcript::RemoteTranscriptState> = self
            .query("transcript:getState", thread_id_args(thread_id))
            .await?;
        Ok(state.context(THREAD_NOT_FOUND)?.total_parts)
    }

    pub(crate) async fn connect_with_fetcher(
        deployment_url: &str,
        fetcher: AuthTokenFetcher,
    ) -> anyhow::Result<Self> {
        let client = ConvexClient::new(deployment_url).await?;
        client.set_auth_token_fetcher(fetcher).await?;
        Ok(Self { client })
    }

    pub(crate) async fn is_closed(&self) -> bool {
        self.client.is_closed().await
    }

    pub(crate) fn into_rpc_client(self) -> ConvexClient {
        self.client
    }

    pub async fn sync_artifact(
        &self,
        artifact_id: &str,
        repository_key: &str,
        expected_revision: u64,
        content: &str,
    ) -> anyhow::Result<bool> {
        let mut args = artifacts_list_args(repository_key);
        args.insert("artifactId".to_string(), artifact_id.to_string().into());
        args.insert(
            "expectedRevision".to_string(),
            Value::Float64(expected_revision as f64),
        );
        args.insert("content".to_string(), content.to_string().into());
        self.mutation_json("artifacts:syncArtifact", args).await
    }

    pub async fn file_download(&self, file_id: &str) -> anyhow::Result<Option<FileDownload>> {
        let mut args = BTreeMap::new();
        args.insert("fileId".to_string(), file_id.to_string().into());
        self.mutation_json("files:downloadUrl", args).await
    }

    async fn query_json<T: for<'de> serde::Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        decode_labeled_function_result(self.client.query(function, args).await?, function)
    }

    async fn mutation_json<T: for<'de> serde::Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        decode_labeled_function_result(self.client.mutation(function, args).await?, function)
    }

    pub async fn mutate<T: for<'de> serde::Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        self.mutation_json(function, args).await
    }

    pub async fn query<T: for<'de> serde::Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        self.query_json(function, args).await
    }

    pub async fn act<T: for<'de> serde::Deserialize<'de>>(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<T> {
        decode_labeled_function_result(self.client.action(function, args).await?, function)
    }
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDownload {
    pub name: String,
    pub media_type: String,
    pub url: String,
    #[serde(deserialize_with = "sprocket_convex::deserialize_convex_u64")]
    pub size: u64,
}

pub(crate) fn thread_id_args(thread_id: &str) -> BTreeMap<String, Value> {
    let mut args = BTreeMap::new();
    args.insert("threadId".to_string(), thread_id.to_string().into());
    args
}

fn artifacts_list_args(repository_key: &str) -> BTreeMap<String, Value> {
    let mut args = BTreeMap::new();
    args.insert(
        "repositoryKey".to_string(),
        repository_key.to_string().into(),
    );
    args
}

pub async fn retry_after_failure() {
    sleep(Duration::from_secs(2)).await;
}
