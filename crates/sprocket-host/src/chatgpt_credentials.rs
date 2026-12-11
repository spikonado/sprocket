mod oauth;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use anyhow::{Context, bail, ensure};
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use sprocket_agent::{
    ChatGptAccess, ChatGptConnectionUnavailable, ChatGptCredentials, ChatGptSessionDisconnected,
};
use tokio::sync::{Mutex, watch};
use uuid::Uuid;

use oauth::{
    DYNAMIC_CLIENT, ISSUER, Refresh, ReturningAccount, authorization_url, issued_client,
    require_scopes,
};

use crate::sealed_file::{SealedFile, os_key_store};

const STORE_FILE: &str = "chatgpt-siwc.json";

#[derive(Clone)]
pub struct ChatGptService {
    state: Arc<Mutex<Store>>,
    file: Arc<SealedFile>,
    issuer: String,
    token_endpoint: String,
    client: reqwest::Client,
    watches: Arc<StdMutex<HashMap<String, UserWatches>>>,
    memory_ahead_of_disk: Arc<AtomicBool>,
    storage_error: Option<String>,
    #[cfg(test)]
    persist_failure_after: Arc<StdMutex<Option<usize>>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Store {
    version: u32,
    host_id: String,
    users: HashMap<String, UserAccounts>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "StoredUserAccounts")]
struct UserAccounts {
    accounts: Vec<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredUserAccounts {
    accounts: Vec<Account>,
    active: Option<String>,
}

impl From<StoredUserAccounts> for UserAccounts {
    fn from(mut stored: StoredUserAccounts) -> Self {
        if let Some(position) = stored
            .accounts
            .iter()
            .position(|account| Some(&account.connection_id) == stored.active.as_ref())
        {
            let primary = stored.accounts.remove(position);
            stored.accounts.insert(0, primary);
        }
        Self {
            accounts: stored.accounts,
        }
    }
}

struct UserWatches {
    first: watch::Sender<Option<String>>,
    sessions: HashMap<String, watch::Sender<Option<String>>>,
}

impl Default for UserWatches {
    fn default() -> Self {
        Self {
            first: watch::channel(None).0,
            sessions: HashMap::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Account {
    connection_id: String,
    client_id: String,
    subject: String,
    email: Option<String>,
    session_id: String,
    tokens: Option<Tokens>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    retired_refresh_tokens: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    id_token: String,
    scopes: Vec<String>,
    expires_at: u64,
    earliest_refresh_at: u64,
    refresh_in_flight: bool,
}

pub struct PendingGrant {
    user: String,
    expected_connection: Option<String>,
    expected_session: Option<String>,
    client_id: String,
    subject: String,
    email: Option<String>,
    tokens: Tokens,
}

#[derive(Clone)]
pub struct SignIn {
    pub user: String,
    pub connection: Option<String>,
    pub redirect_uri: String,
    pub nonce: String,
    pub verifier: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    accounts: Vec<AccountStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountStatus {
    connection_id: String,
    label: String,
    connected: bool,
}

fn now() -> u64 {
    crate::now_ms() / 1000
}

fn session(accounts: &UserAccounts) -> Option<String> {
    accounts
        .accounts
        .iter()
        .find(|account| account.tokens.is_some())
        .map(|account| account.session_id.clone())
}

/// An expired session is an ordinary reconnect. Any other disconnect means a refresh could not
/// finish safely, which is a fault: the cause stays in the log and the user is asked to reconnect.
fn disconnected(error: anyhow::Error) -> anyhow::Error {
    if error.is::<ChatGptConnectionUnavailable>() {
        return error;
    }
    tracing::error!("ChatGPT session disconnected after an unsafe refresh: {error:#}");
    ChatGptSessionDisconnected.into()
}

/// A connection state the user resolves, which runs show them instead of reporting as a bug.
pub(super) fn unavailable(message: impl Into<String>) -> anyhow::Error {
    ChatGptConnectionUnavailable(message.into()).into()
}

fn credential_account<'a>(
    state: &'a mut Store,
    user: &str,
    pinned_session: Option<&str>,
) -> anyhow::Result<&'a mut Account> {
    let not_connected =
        || unavailable("Connect ChatGPT locally in Settings before starting a run.");
    let accounts = state.users.get_mut(user).ok_or_else(not_connected)?;
    if let Some(pinned) = pinned_session {
        return accounts
            .accounts
            .iter_mut()
            .find(|account| account.session_id == pinned && account.tokens.is_some())
            .ok_or_else(|| unavailable("ChatGPT account changed. Start a new run."));
    }
    accounts
        .accounts
        .iter_mut()
        .find(|account| account.tokens.is_some())
        .ok_or_else(not_connected)
}

impl ChatGptService {
    pub fn load(data_dir: &Path) -> anyhow::Result<Arc<Self>> {
        Self::load_with_issuer(data_dir, ISSUER)
    }

    pub fn load_or_unavailable(data_dir: &Path) -> anyhow::Result<Arc<Self>> {
        Self::load(data_dir).or_else(|error| {
            Self::from_state(
                SealedFile::new(data_dir.join(STORE_FILE), os_key_store()),
                Store {
                    version: 1,
                    host_id: format!("urn:uuid:{}", Uuid::new_v4()),
                    users: HashMap::new(),
                },
                ISSUER,
                Some(format!("Local ChatGPT storage is unavailable: {error:#}. Preserve {STORE_FILE} in the Sprocket data directory and repair or restore it, then restart Sprocket. Other providers remain available.")),
            )
        })
    }

    pub fn available(&self) -> bool {
        self.storage_error.is_none()
    }

    fn require_storage(&self) -> anyhow::Result<()> {
        if let Some(error) = &self.storage_error {
            bail!("{error}");
        }
        Ok(())
    }

    fn load_with_issuer(data_dir: &Path, issuer: &str) -> anyhow::Result<Arc<Self>> {
        let file = SealedFile::new(data_dir.join(STORE_FILE), os_key_store());
        let mut state: Store = match file.read().context("Could not read local ChatGPT state")? {
            Some(bytes) => {
                serde_json::from_slice(&bytes).context("Could not read local ChatGPT state.")?
            }
            None => Store {
                version: 1,
                host_id: format!("urn:uuid:{}", Uuid::new_v4()),
                users: HashMap::new(),
            },
        };
        ensure!(
            state.version == 1,
            "Unsupported local ChatGPT state version."
        );
        ensure!(
            state.host_id.starts_with("urn:uuid:") && Uuid::parse_str(&state.host_id[9..]).is_ok(),
            "Invalid local ChatGPT host identity."
        );
        for accounts in state.users.values_mut() {
            for account in &mut accounts.accounts {
                issued_client(Some(&account.client_id), None)?;
                ensure!(
                    !account.subject.is_empty(),
                    "Invalid local ChatGPT identity."
                );
                if account
                    .tokens
                    .as_ref()
                    .is_some_and(|tokens| tokens.refresh_in_flight)
                {
                    if let Some(tokens) = account.tokens.take() {
                        account.retired_refresh_tokens.push(tokens.refresh_token);
                    }
                    account.session_id = Uuid::new_v4().to_string();
                }
            }
            accounts.accounts.retain(|account| {
                account.tokens.is_some() || !account.retired_refresh_tokens.is_empty()
            });
        }
        state
            .users
            .retain(|_, accounts| !accounts.accounts.is_empty());
        file.write(&serde_json::to_vec(&state)?)?;
        Self::from_state(file, state, issuer, None)
    }

    fn from_state(
        file: SealedFile,
        state: Store,
        issuer: &str,
        storage_error: Option<String>,
    ) -> anyhow::Result<Arc<Self>> {
        let watches = state
            .users
            .iter()
            .map(|(user, accounts)| {
                (
                    user.clone(),
                    UserWatches {
                        first: watch::channel(session(accounts)).0,
                        sessions: HashMap::new(),
                    },
                )
            })
            .collect();
        Ok(Arc::new(Self {
            state: Arc::new(Mutex::new(state)),
            file: Arc::new(file),
            issuer: issuer.to_owned(),
            token_endpoint: format!("{issuer}/api/accounts/oauth/token"),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .build()?,
            watches: Arc::new(StdMutex::new(watches)),
            memory_ahead_of_disk: Arc::new(AtomicBool::new(false)),
            storage_error,
            #[cfg(test)]
            persist_failure_after: Arc::new(StdMutex::new(None)),
        }))
    }

    /// A failed write is always Sprocket's fault, so it is logged here once for every caller;
    /// runs see it only as a retryable credential failure.
    async fn persist(&self, state: &Store) -> anyhow::Result<()> {
        // Unavailable storage was already reported when it failed to load.
        self.require_storage()?;
        self.write(state)
            .await
            .inspect_err(|error| tracing::error!("failed to save ChatGPT credentials: {error:#}"))
    }

    async fn write(&self, state: &Store) -> anyhow::Result<()> {
        self.memory_ahead_of_disk.store(true, Ordering::Release);
        #[cfg(test)]
        {
            let mut failure_after = self.persist_failure_after.lock().unwrap();
            if let Some(remaining) = failure_after.as_mut() {
                if *remaining == 0 {
                    *failure_after = None;
                    bail!("Could not save local ChatGPT credentials.");
                }
                *remaining -= 1;
            }
        }
        let bytes = serde_json::to_vec(state)?;
        let file = Arc::clone(&self.file);
        tokio::task::spawn_blocking(move || file.write(&bytes))
            .await
            .context("ChatGPT storage task stopped.")?
            .context("Could not save local ChatGPT credentials.")?;
        self.memory_ahead_of_disk.store(false, Ordering::Release);
        Ok(())
    }

    async fn persist_refresh_in_flight(
        &self,
        state: &Store,
        user: &str,
        pinned_session: Option<&str>,
    ) -> anyhow::Result<()> {
        let mut on_disk = state.clone();
        credential_account(&mut on_disk, user, pinned_session)?
            .tokens
            .as_mut()
            .context("Reconnect ChatGPT locally in Settings.")?
            .refresh_in_flight = true;
        self.persist(&on_disk).await
    }

    fn notify(&self, user: &str, accounts: &UserAccounts) {
        let mut watches = self
            .watches
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let watches = watches.entry(user.to_owned()).or_default();
        watches.first.send_replace(session(accounts));
        watches.sessions.retain(|pinned, sender| {
            if sender.receiver_count() == 0 {
                return false;
            }
            let connected = accounts
                .accounts
                .iter()
                .any(|account| &account.session_id == pinned && account.tokens.is_some());
            sender.send_replace(connected.then(|| pinned.clone()));
            true
        });
    }

    pub fn for_user(self: &Arc<Self>, user: String) -> Arc<dyn ChatGptCredentials> {
        Arc::new(UserCredentials {
            service: Arc::clone(self),
            user,
            pinned: None,
        })
    }

    async fn fallback(
        self: &Arc<Self>,
        user: &str,
        attempted: &[String],
    ) -> anyhow::Result<Option<Arc<dyn ChatGptCredentials>>> {
        self.require_storage()?;
        let state = self.state.lock().await;
        let Some(account) = state.users.get(user).and_then(|accounts| {
            accounts.accounts.iter().find(|account| {
                account.tokens.is_some() && !attempted.contains(&account.session_id)
            })
        }) else {
            return Ok(None);
        };
        let session_id = account.session_id.clone();
        let mut watches = self
            .watches
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let connection = watches
            .entry(user.to_owned())
            .or_default()
            .sessions
            .entry(session_id.clone())
            .or_insert_with(|| watch::channel(Some(session_id.clone())).0)
            .subscribe();
        Ok(Some(Arc::new(UserCredentials {
            service: Arc::clone(self),
            user: user.to_owned(),
            pinned: Some((session_id, connection)),
        })))
    }

    pub async fn authorization(&self, sign_in: &SignIn, state: &str) -> anyhow::Result<String> {
        self.require_storage()?;
        let stored = self.state.lock().await;
        let account = sign_in
            .connection
            .as_deref()
            .map(|connection| {
                stored
                    .users
                    .get(&sign_in.user)
                    .and_then(|accounts| {
                        accounts
                            .accounts
                            .iter()
                            .find(|account| account.connection_id == connection)
                    })
                    .context("Saved ChatGPT account was not found.")
            })
            .transpose()?;
        authorization_url(
            sign_in,
            state,
            &stored.host_id,
            account.map_or(DYNAMIC_CLIENT, |account| account.client_id.as_str()),
            account.map(|account| ReturningAccount {
                id_token: account
                    .tokens
                    .as_ref()
                    .map(|tokens| tokens.id_token.as_str()),
                email: account.email.as_deref(),
            }),
        )
    }

    pub async fn exchange(
        &self,
        sign_in: &SignIn,
        code: &str,
        callback_client: Option<&str>,
    ) -> anyhow::Result<PendingGrant> {
        let account = {
            let state = self.state.lock().await;
            sign_in
                .connection
                .as_deref()
                .map(|connection| {
                    state
                        .users
                        .get(&sign_in.user)
                        .and_then(|accounts| {
                            accounts
                                .accounts
                                .iter()
                                .find(|account| account.connection_id == connection)
                        })
                        .cloned()
                        .context("Saved ChatGPT account was not found.")
                })
                .transpose()?
        };
        let client_id = issued_client(
            account.as_ref().map(|account| account.client_id.as_str()),
            callback_client,
        )?;
        let (tokens, identity) = oauth::exchange(
            &self.client,
            &self.token_endpoint,
            &self.issuer,
            &client_id,
            code,
            sign_in,
            account.as_ref().map(|account| account.subject.as_str()),
        )
        .await?;
        Ok(PendingGrant {
            user: sign_in.user.clone(),
            expected_connection: sign_in.connection.clone(),
            expected_session: account.as_ref().map(|account| account.session_id.clone()),
            client_id,
            subject: identity.sub,
            email: identity.email,
            tokens,
        })
    }

    pub async fn discard(&self, grant: PendingGrant) {
        self.revoke(&grant.client_id, &grant.tokens.refresh_token)
            .await;
    }

    pub async fn commit(&self, user: &str, grant: PendingGrant) -> anyhow::Result<()> {
        let mut state = self.state.lock().await;
        let outcome = async {
            ensure!(
                grant.user == user,
                "ChatGPT sign-in belongs to another Sprocket account."
            );
            let mut candidate = state.clone();
            let accounts = candidate.users.entry(user.to_owned()).or_default();
            let existing = if let Some(connection) = &grant.expected_connection {
                let account = accounts
                    .accounts
                    .iter_mut()
                    .find(|account| &account.connection_id == connection)
                    .context("ChatGPT account changed while signing in.")?;
                ensure!(
                    Some(&account.session_id) == grant.expected_session.as_ref()
                        && account.client_id == grant.client_id
                        && account.subject == grant.subject,
                    "ChatGPT account changed while signing in."
                );
                Some(account)
            } else {
                accounts.accounts.iter_mut().find(|account| {
                    account.client_id == grant.client_id && account.subject == grant.subject
                })
            };
            let connection_id = existing.as_ref().map_or_else(
                || Uuid::new_v4().to_string(),
                |account| account.connection_id.clone(),
            );
            let mut retired_refresh_tokens = existing
                .as_ref()
                .map(|account| account.retired_refresh_tokens.clone())
                .unwrap_or_default();
            if let Some(tokens) = existing
                .as_ref()
                .and_then(|account| account.tokens.as_ref())
                && tokens.refresh_token != grant.tokens.refresh_token
                && !retired_refresh_tokens.contains(&tokens.refresh_token)
            {
                retired_refresh_tokens.push(tokens.refresh_token.clone());
            }
            let account = Account {
                connection_id: connection_id.clone(),
                client_id: grant.client_id.clone(),
                subject: grant.subject.clone(),
                email: grant.email.clone(),
                session_id: Uuid::new_v4().to_string(),
                tokens: Some(grant.tokens.clone()),
                retired_refresh_tokens,
            };
            if let Some(existing) = existing {
                *existing = account;
            } else {
                accounts.accounts.push(account);
            }
            self.persist(&candidate).await?;
            *state = candidate;
            self.notify(user, state.users.get(user).unwrap());
            let retired = state.users[user]
                .accounts
                .iter()
                .find(|account| account.connection_id == connection_id)
                .unwrap()
                .retired_refresh_tokens
                .clone();
            let mut revoked = false;
            for token in retired {
                if self.revoke(&grant.client_id, &token).await {
                    revoked = true;
                    let account = state
                        .users
                        .get_mut(user)
                        .unwrap()
                        .accounts
                        .iter_mut()
                        .find(|account| account.connection_id == connection_id)
                        .unwrap();
                    account
                        .retired_refresh_tokens
                        .retain(|stored| stored != &token);
                }
            }
            if revoked {
                // `persist` logs a failure; the retired token is revoked either way.
                let _ = self.persist(&state).await;
            }
            Ok(())
        }
        .await;
        drop(state);
        if outcome.is_err() {
            self.discard(grant).await;
        }
        outcome
    }

    pub async fn reorder(&self, user: &str, connections: Vec<String>) -> anyhow::Result<()> {
        let service = self.clone();
        let user = user.to_owned();
        tokio::spawn(async move {
            let mut state = service.state.lock().await;
            let mut candidate = state.clone();
            let accounts = candidate
                .users
                .get_mut(&user)
                .context("Saved ChatGPT account was not found.")?;
            ensure!(
                connections.len()
                    == accounts
                        .accounts
                        .iter()
                        .filter(|account| account.tokens.is_some())
                        .count()
                    && connections.iter().enumerate().all(|(index, connection)| {
                        !connections[..index].contains(connection)
                            && accounts.accounts.iter().any(|account| {
                                &account.connection_id == connection && account.tokens.is_some()
                            })
                    }),
                "ChatGPT accounts changed. Refresh Settings and reorder them again."
            );
            accounts.accounts.sort_by_key(|account| {
                connections
                    .iter()
                    .position(|connection| connection == &account.connection_id)
                    .unwrap_or(connections.len())
            });
            service.persist(&candidate).await?;
            *state = candidate;
            service.notify(&user, state.users.get(&user).unwrap());
            Ok(())
        })
        .await
        .context("ChatGPT reorder task stopped.")?
    }

    async fn revoke(&self, client_id: &str, refresh_token: &str) -> bool {
        oauth::revoke(&self.client, &self.issuer, client_id, refresh_token).await
    }

    pub async fn disconnect(&self, user: &str, connection: &str) -> anyhow::Result<Option<String>> {
        self.forget(user, connection, false).await
    }

    async fn forget(
        &self,
        user: &str,
        connection: &str,
        only_if_tokenless: bool,
    ) -> anyhow::Result<Option<String>> {
        let service = self.clone();
        let user = user.to_owned();
        let connection = connection.to_owned();
        tokio::spawn(async move {
            let mut state = service.state.lock().await;
            let mut candidate = state.clone();
            let account = candidate.users.get_mut(&user)
                .and_then(|accounts| accounts.accounts.iter_mut().find(|account| account.connection_id == connection));
            if only_if_tokenless && account.as_ref().is_none_or(|account| account.tokens.is_some()) {
                return Ok(None);
            }
            let account = account.context("Saved ChatGPT account was not found.")?;
            if let Some(tokens) = account.tokens.take() {
                account.retired_refresh_tokens.push(tokens.refresh_token);
            }
            account.subject = "signed-out".to_owned();
            account.email = None;
            account.session_id = Uuid::new_v4().to_string();
            let marker_session = account.session_id.clone();
            let retired = account.retired_refresh_tokens.clone();
            let client_id = account.client_id.clone();
            service.persist(&candidate).await?;
            *state = candidate;
            service.notify(&user, &state.users[&user]);
            drop(state);
            let mut confirmed = true;
            for token in retired {
                confirmed &= service.revoke(&client_id, &token).await;
            }
            let mut state = service.state.lock().await;
            let saved = if let Some(accounts) = state.users.get_mut(&user) {
                accounts.accounts.retain(|account| {
                    account.connection_id != connection || account.session_id != marker_session
                });
                if accounts.accounts.is_empty() {
                    state.users.remove(&user);
                }
                service.persist(&state).await
            } else {
                Ok(())
            };
            let warning = (!confirmed).then(|| "Signed out locally. OpenAI revocation could not be confirmed. Remove the agent in ChatGPT settings if needed.".to_owned());
            if let Err(error) = saved {
                return Err(match warning {
                    Some(warning) => anyhow::anyhow!("{error} {warning}"),
                    None => error,
                });
            }
            Ok(warning)
        }).await.context("ChatGPT sign-out task stopped.")?
    }

    async fn access(&self, user: &str) -> anyhow::Result<ChatGptAccess> {
        self.access_session(user, None).await
    }

    async fn access_session(
        &self,
        user: &str,
        pinned_session: Option<&str>,
    ) -> anyhow::Result<ChatGptAccess> {
        self.require_storage()?;
        let mut state = self.state.lock().await;
        if self.memory_ahead_of_disk.load(Ordering::Acquire) {
            self.persist(&state).await?;
        }
        let account = credential_account(&mut state, user, pinned_session)?;
        let tokens = account
            .tokens
            .clone()
            .ok_or_else(|| unavailable("Reconnect ChatGPT locally in Settings."))?;
        require_scopes(&tokens.scopes)?;
        if tokens.expires_at > now().saturating_add(60) {
            return Ok(ChatGptAccess {
                connection_id: account.session_id.clone(),
                access_token: tokens.access_token,
                expires_at: tokens.expires_at.saturating_mul(1000),
            });
        }
        if now() < tokens.earliest_refresh_at {
            return Err(unavailable(
                "ChatGPT credentials cannot refresh yet. Retry later.",
            ));
        }
        let client_id = account.client_id.clone();
        let subject = account.subject.clone();
        self.persist_refresh_in_flight(&state, user, pinned_session)
            .await?;
        let outcome = self.refresh(&client_id, &subject, &tokens).await;
        let account = credential_account(&mut state, user, pinned_session)?;
        let result = match outcome {
            Refresh::Refreshed(refreshed) => {
                let access = ChatGptAccess {
                    connection_id: account.session_id.clone(),
                    access_token: refreshed.access_token.clone(),
                    expires_at: refreshed.expires_at.saturating_mul(1000),
                };
                account.tokens = Some(refreshed);
                Ok(access)
            }
            Refresh::Retry(message) => Err(anyhow::anyhow!(message)),
            Refresh::Disconnect(error) => {
                account.tokens = None;
                account.session_id = Uuid::new_v4().to_string();
                self.notify(user, &state.users[user]);
                Err(disconnected(error))
            }
        };
        if let Err(error) = self.persist(&state).await {
            // A disconnect is still what the run must report; the memory state already holds it,
            // and saving is retried before the next credential access.
            return result.and(Err(error));
        }
        result
    }

    async fn refresh(&self, client_id: &str, subject: &str, tokens: &Tokens) -> Refresh {
        oauth::refresh(
            &self.client,
            &self.token_endpoint,
            &self.issuer,
            client_id,
            subject,
            tokens,
        )
        .await
    }

    pub async fn status(&self, user: &str) -> anyhow::Result<ServiceStatus> {
        let service = self.clone();
        let user = user.to_owned();
        tokio::spawn(async move {
            let mut error = service.storage_error.clone();
            let mut cleanup_warning = None;
            if error.is_none() {
                let forgotten = {
                    let state = service.state.lock().await;
                    state
                        .users
                        .get(&user)
                        .map(|accounts| {
                            accounts
                                .accounts
                                .iter()
                                .filter(|account| account.tokens.is_none())
                                .map(|account| account.connection_id.clone())
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                };
                for connection in forgotten {
                    match service.forget(&user, &connection, true).await {
                        Ok(Some(warning)) => cleanup_warning = Some(warning),
                        Ok(None) => {}
                        Err(failure) => error = Some(failure.to_string()),
                    }
                }
            }
            let connected = {
                let state = service.state.lock().await;
                if service.memory_ahead_of_disk.load(Ordering::Acquire)
                    && let Err(failure) = service.persist(&state).await
                {
                    error = Some(failure.to_string());
                }
                state.users.get(&user).and_then(session).is_some()
            };
            if connected
                && error.is_none()
                && let Err(failure) = service.access(&user).await
            {
                error = Some(failure.to_string());
            }
            let state = service.state.lock().await;
            let accounts = state.users.get(&user).cloned().unwrap_or_default();
            Ok(ServiceStatus {
                accounts: accounts
                    .accounts
                    .iter()
                    .filter(|account| account.tokens.is_some())
                    .map(|account| AccountStatus {
                        connection_id: account.connection_id.clone(),
                        label: account
                            .email
                            .clone()
                            .unwrap_or_else(|| "ChatGPT account".into()),
                        connected: account.tokens.is_some(),
                    })
                    .collect(),
                error: match (error, cleanup_warning) {
                    (Some(error), Some(warning)) => Some(format!("{error} {warning}")),
                    (error, warning) => error.or(warning),
                },
            })
        })
        .await
        .context("ChatGPT status task stopped.")?
    }
}

struct UserCredentials {
    service: Arc<ChatGptService>,
    user: String,
    pinned: Option<(String, watch::Receiver<Option<String>>)>,
}

impl ChatGptCredentials for UserCredentials {
    fn connection(&self) -> watch::Receiver<Option<String>> {
        if let Some((_, connection)) = &self.pinned {
            return connection.clone();
        }
        let mut watches = self
            .service
            .watches
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        watches
            .entry(self.user.clone())
            .or_default()
            .first
            .subscribe()
    }

    fn credential(&self) -> BoxFuture<'_, anyhow::Result<ChatGptAccess>> {
        let service = Arc::clone(&self.service);
        let user = self.user.clone();
        let pinned_session = self.pinned.as_ref().map(|(session, _)| session.clone());
        Box::pin(async move {
            crate::run_to_completion(async move {
                service
                    .access_session(&user, pinned_session.as_deref())
                    .await
            })
            .await
            .context("ChatGPT refresh task stopped.")?
        })
    }

    fn fallback(
        &self,
        attempted: Vec<String>,
    ) -> BoxFuture<'_, anyhow::Result<Option<Arc<dyn ChatGptCredentials>>>> {
        Box::pin(async move { self.service.fallback(&self.user, &attempted).await })
    }
}

#[cfg(test)]
mod tests;
