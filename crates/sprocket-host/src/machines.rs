use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use convex::Value;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep, timeout};
use tokio_util::sync::CancellationToken;

use crate::convex_clients::ConvexClients;
use crate::machine_identity::MachineIdentity;

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
const RPC_TIMEOUT: Duration = Duration::from_secs(10);
const MACHINE_ONLINE_THRESHOLD: Duration = Duration::from_secs(90);
const REGISTRATION_FRESHNESS: Duration = Duration::from_secs(45);
const REGISTRATION_TIMEOUT: Duration =
    Duration::from_secs(MACHINE_ONLINE_THRESHOLD.as_secs() + 2 * RPC_TIMEOUT.as_secs());

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisteredMachine {
    machine_id: String,
    user_id: String,
}

#[derive(serde::Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum RegistrationResult {
    Registered(RegisteredMachine),
    Busy {
        #[serde(
            rename = "retryAfterMs",
            deserialize_with = "sprocket_convex::deserialize_convex_u64"
        )]
        retry_after_ms: u64,
    },
}

async fn register_when_available<F, Fut>(
    shutdown: &CancellationToken,
    mut attempt: F,
) -> anyhow::Result<RegisteredMachine>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = anyhow::Result<RegistrationResult>>,
{
    let registration = timeout(REGISTRATION_TIMEOUT, async {
        loop {
            match attempt().await? {
                RegistrationResult::Registered(machine) => return Ok(machine),
                RegistrationResult::Busy { retry_after_ms } => {
                    sleep(Duration::from_millis(retry_after_ms.max(1))).await;
                }
            }
        }
    });
    tokio::select! {
        biased;
        _ = shutdown.cancelled() => anyhow::bail!("machine manager is shutting down"),
        result = registration => result.map_err(|_| anyhow::anyhow!(
            "Machine is still active in another Sprocket process. Close that process and try again."
        ))?,
    }
}

struct AccountPresence {
    heartbeat: JoinHandle<()>,
    last_confirmed_at: Instant,
}

pub struct MachineManager {
    convex: Arc<ConvexClients>,
    identity: Arc<MachineIdentity>,
    accounts: Mutex<HashMap<String, AccountPresence>>,
    account_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    shutdown: CancellationToken,
}

impl MachineManager {
    pub fn new(convex: Arc<ConvexClients>, identity: Arc<MachineIdentity>) -> Arc<Self> {
        Arc::new(Self {
            convex,
            identity,
            accounts: Mutex::new(HashMap::new()),
            account_locks: Mutex::new(HashMap::new()),
            shutdown: CancellationToken::new(),
        })
    }

    pub async fn register(self: &Arc<Self>, expected_user_id: &str) -> anyhow::Result<()> {
        let account = self.account_lock(expected_user_id, false).await?;
        let _account = account.lock().await;
        self.ensure_running()?;
        if self.is_fresh_live(expected_user_id).await {
            return Ok(());
        }
        let registered = self.register_remote(expected_user_id).await?;
        if registered.machine_id != self.identity.installation_id {
            anyhow::bail!("machine registration returned a different installation");
        }
        if registered.user_id != expected_user_id {
            anyhow::bail!("native and browser sessions belong to different users");
        }
        let user_id = registered.user_id;
        let confirmed_at = Instant::now();
        let mut accounts = self.accounts.lock().await;
        if let Some(presence) = accounts.get_mut(&user_id)
            && !presence.heartbeat.is_finished()
        {
            presence.last_confirmed_at = confirmed_at;
            return Ok(());
        }
        let heartbeat = self.spawn_heartbeat(user_id.clone());
        if let Some(previous) = accounts.insert(
            user_id,
            AccountPresence {
                heartbeat,
                last_confirmed_at: confirmed_at,
            },
        ) {
            previous.heartbeat.abort();
        }
        Ok(())
    }

    fn spawn_heartbeat(self: &Arc<Self>, user_id: String) -> JoinHandle<()> {
        let manager = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                sleep(HEARTBEAT_INTERVAL).await;
                if !manager.has_presence(&user_id).await {
                    break;
                }
                if let Err(error) = manager.heartbeat(&user_id).await {
                    tracing::warn!("machine heartbeat failed: {error:#}");
                    if is_terminal_heartbeat_error(&error) || !manager.has_presence(&user_id).await
                    {
                        break;
                    }
                }
            }
        })
    }

    pub async fn end(&self, user_id: &str) -> anyhow::Result<()> {
        let account = self.account_lock(user_id, true).await?;
        let _account = account.lock().await;
        let Some(presence) = self.accounts.lock().await.remove(user_id) else {
            return Ok(());
        };
        presence.heartbeat.abort();
        self.end_remote(user_id).await
    }

    pub fn stop_registration(&self) {
        self.shutdown.cancel();
    }

    pub async fn shutdown(&self) {
        self.stop_registration();
        self.end_all().await;
    }

    pub async fn end_all(&self) {
        let users = self
            .account_locks
            .lock()
            .await
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        for user_id in users {
            if let Err(error) = self.end(&user_id).await {
                tracing::warn!("failed to end machine presence: {error:#}");
            }
        }
    }

    async fn account_lock(
        &self,
        user_id: &str,
        allow_shutdown: bool,
    ) -> anyhow::Result<Arc<Mutex<()>>> {
        let mut locks = self.account_locks.lock().await;
        if !allow_shutdown {
            self.ensure_running()?;
        }
        Ok(locks
            .entry(user_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone())
    }

    fn ensure_running(&self) -> anyhow::Result<()> {
        if self.shutdown.is_cancelled() {
            anyhow::bail!("machine manager is shutting down");
        }
        Ok(())
    }

    async fn has_presence(&self, user_id: &str) -> bool {
        self.accounts.lock().await.contains_key(user_id)
    }

    async fn is_fresh_live(&self, user_id: &str) -> bool {
        self.accounts
            .lock()
            .await
            .get(user_id)
            .is_some_and(|presence| {
                !presence.heartbeat.is_finished()
                    && presence.last_confirmed_at.elapsed() < REGISTRATION_FRESHNESS
            })
    }

    async fn heartbeat(&self, user_id: &str) -> anyhow::Result<()> {
        let account = self.account_lock(user_id, true).await?;
        let _account = account.lock().await;
        if !self.has_presence(user_id).await {
            return Ok(());
        }
        let error = match timeout(RPC_TIMEOUT, async {
            let _: serde_json::Value = self
                .convex
                .client_for(user_id)
                .await?
                .mutate("machines:heartbeatProcess", self.process_args())
                .await?;
            anyhow::Ok(())
        })
        .await
        {
            Ok(Ok(())) => {
                if let Some(presence) = self.accounts.lock().await.get_mut(user_id) {
                    presence.last_confirmed_at = Instant::now();
                }
                return Ok(());
            }
            Ok(Err(error)) => error,
            Err(_) => anyhow::anyhow!("machine heartbeat timed out"),
        };
        if is_terminal_heartbeat_error(&error) {
            self.accounts.lock().await.remove(user_id);
        }
        Err(error)
    }

    async fn register_remote(&self, expected_user_id: &str) -> anyhow::Result<RegisteredMachine> {
        register_when_available(&self.shutdown, || async {
            self.ensure_running()?;
            timeout(RPC_TIMEOUT, async {
                self.convex
                    .client_for(expected_user_id)
                    .await?
                    .mutate("machines:registerProcess", self.registration_args())
                    .await
            })
            .await
            .map_err(|_| anyhow::anyhow!("machine registration timed out"))?
        })
        .await
    }

    async fn end_remote(&self, user_id: &str) -> anyhow::Result<()> {
        timeout(RPC_TIMEOUT, async {
            let _: serde_json::Value = self
                .convex
                .client_for(user_id)
                .await?
                .mutate("machines:endProcess", self.process_args())
                .await?;
            anyhow::Ok(())
        })
        .await
        .map_err(|_| anyhow::anyhow!("ending machine presence timed out"))??;
        Ok(())
    }

    fn registration_args(&self) -> BTreeMap<String, Value> {
        BTreeMap::from([
            (
                "machineId".into(),
                self.identity.installation_id.clone().into(),
            ),
            ("processId".into(), self.identity.process_id.clone().into()),
            (
                "friendlyName".into(),
                self.identity.friendly_name.clone().into(),
            ),
            ("platform".into(), self.identity.platform.clone().into()),
            (
                "platformVersion".into(),
                self.identity.platform_version.clone().into(),
            ),
            (
                "architecture".into(),
                self.identity.architecture.clone().into(),
            ),
            ("hostname".into(), self.identity.hostname.clone().into()),
            (
                "appVersion".into(),
                sprocket_workspace::SPROCKET_VERSION.to_string().into(),
            ),
        ])
    }

    fn process_args(&self) -> BTreeMap<String, Value> {
        BTreeMap::from([
            (
                "machineId".into(),
                self.identity.installation_id.clone().into(),
            ),
            ("processId".into(), self.identity.process_id.clone().into()),
        ])
    }
}

fn is_terminal_heartbeat_error(error: &anyhow::Error) -> bool {
    error
        .chain()
        .any(|cause| cause.is::<sprocket_convex::AuthSignedOut>())
        || sprocket_convex::convex_error_code(error)
            == Some(sprocket_convex::ConvexErrorCode::MachineNotActive)
}

#[cfg(test)]
mod tests;
