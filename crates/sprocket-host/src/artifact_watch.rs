use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use anyhow::Context;
use convex::Value;
use futures::StreamExt;
use futures::stream::{BoxStream, SelectAll};
use serde::{Deserialize, Serialize};
use sprocket_convex::{decode_labeled_function_result, deserialize_convex_u64};
use sprocket_workspace::artifact_bindings::{
    ArtifactBinding, ArtifactBindingStatus, ArtifactBindings, BindingGuard, content_hash,
};
use sprocket_workspace::read_artifact_file;
use tokio::sync::broadcast;
use tokio::time::{MissedTickBehavior, interval, timeout};

use crate::convex_clients::ConvexClients;
use crate::native_auth::NativeAuthManager;
use crate::transcript_client::UserConvexClient;

const NETWORK_TIMEOUT: Duration = Duration::from_secs(10);
const SUBSCRIPTION_BATCH: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteArtifact {
    #[serde(rename = "_id")]
    pub id: String,
    pub user_id: String,
    pub repository_key: String,
    pub content: String,
    pub title: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub revision: u64,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactMetadata {
    #[serde(rename = "_id")]
    id: String,
    user_id: String,
    repository_key: String,
    title: String,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    revision: u64,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalArtifact {
    #[serde(flatten)]
    pub remote: RemoteArtifact,
    pub local_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactWatchEvent {
    pub artifact_ids: Vec<String>,
    pub version: u64,
}

#[derive(Default)]
struct ProjectEvents {
    version: u64,
}

struct EventChannel {
    sender: broadcast::Sender<ArtifactWatchEvent>,
    state: Mutex<ProjectEvents>,
}

type ProjectKey = (String, String);

pub struct ArtifactWatchers {
    convex: Arc<ConvexClients>,
    native_auth: Arc<NativeAuthManager>,
    bindings_root: PathBuf,
    channels: Mutex<HashMap<ProjectKey, Weak<EventChannel>>>,
}

pub struct ArtifactWatchSession {
    watchers: Arc<ArtifactWatchers>,
    user_id: String,
    repository_key: String,
    channel: Arc<EventChannel>,
    receiver: broadcast::Receiver<ArtifactWatchEvent>,
}

impl ArtifactWatchers {
    pub fn new(
        convex: Arc<ConvexClients>,
        native_auth: Arc<NativeAuthManager>,
        bindings_root: PathBuf,
    ) -> Arc<Self> {
        Arc::new(Self {
            convex,
            native_auth,
            bindings_root,
            channels: Mutex::new(HashMap::new()),
        })
    }

    pub fn bindings(&self, user_id: &str, workspace: &Path) -> ArtifactBindings {
        ArtifactBindings::new(
            &self.bindings_root,
            self.convex.deployment_url(),
            user_id,
            workspace,
        )
    }

    pub fn start(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let watchers = Arc::clone(self);
        tokio::spawn(async move { watchers.run().await })
    }

    async fn run(&self) {
        let mut changes = self.native_auth.subscribe_changes();
        loop {
            changes.borrow_and_update();
            let session = self.native_auth.browser_session(false).await;
            match session {
                Ok(Some(session)) => {
                    tokio::select! {
                        result = self.watch_account(&session.user.id) => {
                            if let Err(error) = result {
                                tracing::warn!("artifact sync disconnected: {error:#}");
                            }
                        }
                        _ = changes.changed() => continue,
                    }
                }
                Ok(None) => {
                    if changes.changed().await.is_err() {
                        return;
                    }
                    continue;
                }
                Err(error) => tracing::warn!("artifact sync sign-in unavailable: {error:#}"),
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                _ = changes.changed() => {}
            }
        }
    }

    pub async fn open(
        self: &Arc<Self>,
        user_id: &str,
        repository_key: &str,
        _workspace_path: &str,
    ) -> ArtifactWatchSession {
        let mut channels = self
            .channels
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        channels.retain(|_, channel| channel.strong_count() > 0);
        let key = (user_id.to_owned(), repository_key.to_owned());
        let channel = channels
            .get(&key)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                let channel = Arc::new(EventChannel {
                    sender: broadcast::channel(64).0,
                    state: Mutex::new(ProjectEvents::default()),
                });
                channels.insert(key, Arc::downgrade(&channel));
                channel
            });
        ArtifactWatchSession {
            watchers: Arc::clone(self),
            user_id: user_id.into(),
            repository_key: repository_key.into(),
            receiver: channel.sender.subscribe(),
            channel,
        }
    }

    fn publish(&self, user_id: &str, repository_key: &str, artifact_ids: Vec<String>) {
        let channel = self
            .channels
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(&(user_id.into(), repository_key.into()))
            .and_then(Weak::upgrade);
        if let Some(channel) = channel {
            let mut state = channel
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            state.version += 1;
            let event = ArtifactWatchEvent {
                artifact_ids,
                version: state.version,
            };
            let _ = channel.sender.send(event);
        }
    }

    pub async fn open_artifact(
        &self,
        user_id: &str,
        repository_key: &str,
        artifact_id: &str,
    ) -> anyhow::Result<Option<LocalArtifact>> {
        self.native_auth.require_user(user_id).await?;
        let client = self.convex.client_for(user_id).await?;
        let store = self.bindings(user_id, Path::new("/"));
        let mut guard = store.lock().await?;
        let metadata: Vec<ArtifactMetadata> = timeout(
            NETWORK_TIMEOUT,
            client.query(
                "artifacts:getArtifactMetadataByIds",
                metadata_args(&[artifact_id.into()]),
            ),
        )
        .await??;
        let Some(metadata) = metadata.into_iter().next() else {
            if guard
                .get(artifact_id)
                .is_some_and(|binding| binding.status == ArtifactBindingStatus::Active)
                && guard.forget_artifact(artifact_id)
            {
                guard.persist().await?;
            }
            return Ok(None);
        };
        anyhow::ensure!(
            metadata.repository_key == repository_key && metadata.user_id == user_id,
            "Artifact not found."
        );
        if let Some(binding) = guard.get(artifact_id) {
            anyhow::ensure!(
                binding.status == ArtifactBindingStatus::Active,
                "Artifact deletion is awaiting local file cleanup"
            );
            if binding
                .synced_revision
                .is_some_and(|revision| revision >= metadata.revision)
            {
                match read_artifact_file(Path::new("/"), &binding.local_path).await {
                    Ok(file) => {
                        return Ok(Some(LocalArtifact {
                            remote: RemoteArtifact {
                                id: metadata.id,
                                user_id: metadata.user_id,
                                repository_key: metadata.repository_key,
                                title: metadata.title,
                                content: file.content,
                                revision: binding.synced_revision.unwrap_or(metadata.revision),
                                updated_at: metadata.updated_at,
                            },
                            local_path: binding.local_path.clone(),
                        }));
                    }
                    Err(error) if is_missing_file(&error) => {}
                    Err(error) => return Err(error),
                }
            }
        }
        let Some(mut remote) = get_artifact(&client, repository_key, artifact_id).await? else {
            if guard.forget_artifact(artifact_id) {
                guard.persist().await?;
            }
            return Ok(None);
        };
        let binding = guard.get(artifact_id).cloned();
        let existing = match binding {
            Some(binding) if binding.status == ArtifactBindingStatus::Active => {
                match tokio::fs::metadata(&binding.local_path).await {
                    Ok(_) => Some(binding),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        guard.forget_artifact(artifact_id);
                        guard.persist().await?;
                        None
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            Some(_) => anyhow::bail!("Artifact deletion is awaiting local file cleanup"),
            None => None,
        };
        let local_path = if let Some(mut binding) = existing {
            guard.validate_destination(Path::new("/"), &binding).await?;
            if reconcile_download(&mut guard, &mut binding, &remote).await? {
                self.publish(user_id, repository_key, vec![artifact_id.into()]);
            }
            remote.content = read_artifact_file(Path::new("/"), &binding.local_path)
                .await?
                .content;
            binding.local_path
        } else {
            let path = store.default_content_path(artifact_id, &remote.title);
            tokio::fs::create_dir_all(path.parent().context("Artifact cache path has no parent")?)
                .await?;
            let path = path
                .to_str()
                .context("Artifact cache path must be UTF-8")?
                .to_owned();
            let binding = ArtifactBinding {
                registration_id: uuid::Uuid::new_v4().to_string(),
                artifact_id: Some(artifact_id.into()),
                local_path: path.clone(),
                content_hash: content_hash(&remote.content),
                synced_revision: Some(remote.revision),
                status: ArtifactBindingStatus::Active,
            };
            guard.validate_destination(Path::new("/"), &binding).await?;
            guard.replace_content(binding, &remote.content).await?;
            path
        };
        Ok(Some(LocalArtifact { remote, local_path }))
    }

    async fn watch_account(&self, user_id: &str) -> anyhow::Result<()> {
        let client = self.convex.client_for(user_id).await?;
        let store = self.bindings(user_id, Path::new("/"));
        let mut ids = Vec::new();
        let mut metadata = HashMap::<String, ArtifactMetadata>::new();
        let mut subscriptions = SelectAll::<
            BoxStream<'static, anyhow::Result<(Vec<String>, Vec<ArtifactMetadata>)>>,
        >::new();
        let mut poll = interval(Duration::from_millis(500));
        poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                update = subscriptions.next(), if !subscriptions.is_empty() => {
                    let (requested, artifacts) = update.context("Artifact subscription ended")??;
                    let present: std::collections::HashSet<_> = artifacts.iter().map(|artifact| artifact.id.as_str()).collect();
                    let mut guard = store.lock().await?;
                    let mut changed = false;
                    for id in requested {
                        if !present.contains(id.as_str()) {
                            if let Some(previous) = metadata.remove(&id) {
                                self.publish(user_id, &previous.repository_key, vec![id.clone()]);
                            }
                            if guard.get(&id).is_some_and(|binding| binding.status == ArtifactBindingStatus::Active) {
                                changed |= guard.forget_artifact(&id);
                            }
                        }
                    }
                    if changed { guard.persist().await?; }
                    for artifact in artifacts {
                        if artifact.user_id != user_id { continue; }
                        if let Some(previous) = metadata.insert(artifact.id.clone(), artifact.clone())
                            && previous.repository_key != artifact.repository_key
                        {
                            self.publish(user_id, &previous.repository_key, vec![artifact.id.clone()]);
                            self.publish(user_id, &artifact.repository_key, vec![artifact.id]);
                        }
                    }
                }
                _ = poll.tick() => {}
            }
            let live = live_bindings(&store).await?;
            let mut next_ids: Vec<_> = live
                .iter()
                .filter_map(|binding| binding.artifact_id.clone())
                .collect();
            next_ids.sort();
            next_ids.dedup();
            if ids != next_ids {
                subscriptions.clear();
                metadata.retain(|id, _| next_ids.binary_search(id).is_ok());
                for batch in next_ids.chunks(SUBSCRIPTION_BATCH) {
                    let requested = batch.to_vec();
                    let args = metadata_args(batch);
                    let subscription = timeout(
                        NETWORK_TIMEOUT,
                        client.subscribe("artifacts:getArtifactMetadataByIds", args),
                    )
                    .await??;
                    subscriptions.push(
                        subscription
                            .map(move |result| {
                                decode_labeled_function_result(
                                    result,
                                    "artifacts:getArtifactMetadataByIds",
                                )
                                .map(|artifacts| (requested.clone(), artifacts))
                            })
                            .boxed(),
                    );
                }
                ids = next_ids;
            }
            for binding in live {
                if let Some(artifact) = binding.artifact_id.as_ref().and_then(|id| metadata.get(id))
                {
                    match sync_binding(&client, &store, artifact, &binding).await {
                        Ok(true) => self.publish(
                            user_id,
                            &artifact.repository_key,
                            vec![artifact.id.clone()],
                        ),
                        Ok(false) => {}
                        Err(error) if is_native_account_revoked(&error) => return Err(error),
                        Err(error) => tracing::warn!(
                            artifact_id = artifact.id,
                            "artifact sync failed: {error:#}"
                        ),
                    }
                }
            }
        }
    }
}

impl ArtifactWatchSession {
    pub fn receiver(&mut self) -> &mut broadcast::Receiver<ArtifactWatchEvent> {
        &mut self.receiver
    }

    pub fn latest_event(&self) -> Option<ArtifactWatchEvent> {
        Some(ArtifactWatchEvent {
            artifact_ids: Vec::new(),
            version: self
                .channel
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .version,
        })
    }

    pub async fn flush(&self) -> anyhow::Result<()> {
        timeout(Duration::from_secs(30), async {
            self.watchers
                .native_auth
                .require_user(&self.user_id)
                .await?;
            let client = self.watchers.convex.client_for(&self.user_id).await?;
            let store = self.watchers.bindings(&self.user_id, Path::new("/"));
            let live = live_bindings(&store).await?;
            let ids: Vec<_> = live
                .iter()
                .filter_map(|binding| binding.artifact_id.clone())
                .collect();
            for batch in ids.chunks(SUBSCRIPTION_BATCH) {
                let artifacts: Vec<ArtifactMetadata> = timeout(
                    NETWORK_TIMEOUT,
                    client.query("artifacts:getArtifactMetadataByIds", metadata_args(batch)),
                )
                .await??;
                for artifact in artifacts.into_iter().filter(|artifact| {
                    artifact.repository_key == self.repository_key
                        && artifact.user_id == self.user_id
                }) {
                    let Some(binding) = live
                        .iter()
                        .find(|binding| binding.artifact_id.as_deref() == Some(&artifact.id))
                    else {
                        continue;
                    };
                    if sync_binding(&client, &store, &artifact, binding).await? {
                        self.watchers.publish(
                            &self.user_id,
                            &self.repository_key,
                            vec![artifact.id],
                        );
                    }
                }
            }
            Ok(())
        })
        .await
        .context("Artifact flush timed out")?
    }
}

fn metadata_args(ids: &[String]) -> BTreeMap<String, Value> {
    BTreeMap::from([(
        "artifactIds".into(),
        Value::Array(ids.iter().cloned().map(Value::String).collect()),
    )])
}

async fn live_bindings(store: &ArtifactBindings) -> anyhow::Result<Vec<ArtifactBinding>> {
    let mut guard = store.lock().await?;
    for id in guard
        .bindings
        .iter()
        .filter(|binding| binding.status == ArtifactBindingStatus::PendingDeletion)
        .filter_map(|binding| binding.artifact_id.clone())
        .collect::<Vec<_>>()
    {
        if let Err(error) = guard.delete_artifact(Path::new("/"), &id).await {
            tracing::warn!(artifact_id = id, "artifact file cleanup failed: {error:#}");
        }
    }
    guard.remove_missing_files().await?;
    Ok(guard
        .bindings
        .iter()
        .filter(|binding| binding.status == ArtifactBindingStatus::Active)
        .cloned()
        .collect())
}

async fn get_artifact(
    client: &UserConvexClient,
    repository_key: &str,
    artifact_id: &str,
) -> anyhow::Result<Option<RemoteArtifact>> {
    let args = BTreeMap::from([
        ("repositoryKey".into(), Value::String(repository_key.into())),
        ("artifactId".into(), Value::String(artifact_id.into())),
    ]);
    timeout(
        NETWORK_TIMEOUT,
        client.query("artifacts:getArtifactContent", args),
    )
    .await?
}

async fn sync_binding(
    client: &UserConvexClient,
    store: &ArtifactBindings,
    metadata: &ArtifactMetadata,
    snapshot: &ArtifactBinding,
) -> anyhow::Result<bool> {
    if snapshot
        .synced_revision
        .is_some_and(|revision| revision >= metadata.revision)
        && let Ok(file) = read_artifact_file(Path::new("/"), &snapshot.local_path).await
        && content_hash(&file.content) == snapshot.content_hash
    {
        return Ok(false);
    }
    let mut guard = store.lock().await?;
    let Some(mut binding) = guard
        .get(&metadata.id)
        .filter(|binding| binding.status == ArtifactBindingStatus::Active)
        .cloned()
    else {
        return Ok(false);
    };
    guard.validate_destination(Path::new("/"), &binding).await?;
    match tokio::fs::metadata(&binding.local_path).await {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            guard.forget_artifact(&metadata.id);
            guard.persist().await?;
            return Ok(true);
        }
        Err(error) => return Err(error.into()),
    };
    if binding
        .synced_revision
        .is_none_or(|revision| metadata.revision > revision)
    {
        let Some(remote) = get_artifact(client, &metadata.repository_key, &metadata.id).await?
        else {
            guard.forget_artifact(&metadata.id);
            guard.persist().await?;
            return Ok(true);
        };
        if reconcile_download(&mut guard, &mut binding, &remote).await? {
            return Ok(true);
        }
    }
    let file = read_artifact_file(Path::new("/"), &binding.local_path).await?;
    let hash = content_hash(&file.content);
    if hash == binding.content_hash {
        return Ok(false);
    }
    let revision = binding
        .synced_revision
        .context("Artifact has no synced revision")?;
    if timeout(
        NETWORK_TIMEOUT,
        client.sync_artifact(
            &metadata.id,
            &metadata.repository_key,
            revision,
            &file.content,
        ),
    )
    .await??
    {
        binding.content_hash = hash;
        binding.synced_revision = Some(revision + 1);
        guard.bind(binding)?;
        guard.persist().await?;
    } else if let Some(remote) =
        get_artifact(client, &metadata.repository_key, &metadata.id).await?
    {
        // A rejected write always restores cloud content, even if its hash matches the baseline.
        replace_from_cloud(&mut guard, &mut binding, &remote).await?;
    } else {
        guard.forget_artifact(&metadata.id);
        guard.persist().await?;
    }
    Ok(true)
}

async fn reconcile_download(
    guard: &mut BindingGuard,
    binding: &mut ArtifactBinding,
    remote: &RemoteArtifact,
) -> anyhow::Result<bool> {
    if binding
        .synced_revision
        .is_some_and(|revision| remote.revision < revision)
    {
        return Ok(false);
    }
    let cloud_hash = content_hash(&remote.content);
    let cloud_changed = match binding.synced_revision {
        Some(revision) => remote.revision > revision,
        None => cloud_hash != binding.content_hash,
    };
    if cloud_changed {
        replace_from_cloud(guard, binding, remote).await?;
        return Ok(true);
    }
    if binding.synced_revision.is_none() {
        binding.synced_revision = Some(remote.revision);
        guard.bind(binding.clone())?;
        guard.persist().await?;
    }
    Ok(false)
}

async fn replace_from_cloud(
    guard: &mut BindingGuard,
    binding: &mut ArtifactBinding,
    remote: &RemoteArtifact,
) -> anyhow::Result<()> {
    binding.content_hash = content_hash(&remote.content);
    binding.synced_revision = Some(remote.revision);
    guard
        .replace_content(binding.clone(), &remote.content)
        .await
}

fn is_missing_file(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    })
}

pub fn is_native_account_revoked(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause.is::<sprocket_convex::AuthSignedOut>()
            || matches!(
                cause.to_string().as_str(),
                "native WorkOS session is signed out"
                    | "native WorkOS session expired"
                    | "authentication session is signed out"
            )
    })
}

#[cfg(test)]
mod tests;
