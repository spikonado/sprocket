use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail, ensure};
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use sprocket_agent::{GrokAccess, GrokCredentials};
use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::sealed_file::{SealedFile, os_key_store};

const STORE_FILE: &str = "grok-oauth.json";
const ISSUER: &str = "https://auth.x.ai";
/// xAI's public Grok CLI client. Loopback OAuth from unlisted clients is rejected.
const CLIENT_ID: &str = "b1a00492-073a-47ea-816f-4c329264a828";
const SCOPE: &str = "openid profile email offline_access grok-cli:access api:access";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_SKEW_SECS: u64 = 120;
const USER_AGENT: &str = concat!("sprocket/", env!("CARGO_PKG_VERSION"));

#[derive(Clone)]
pub struct GrokService {
    state: Arc<Mutex<Store>>,
    file: Arc<SealedFile>,
    issuer: String,
    client: reqwest::Client,
    logins: Arc<Mutex<HashMap<String, Login>>>,
    login_errors: Arc<Mutex<HashMap<String, String>>>,
    refreshes: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    storage_error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Store {
    version: u32,
    users: HashMap<String, Account>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Account {
    access_token: String,
    refresh_token: String,
    expires_at: u64,
    email: Option<String>,
    subject: Option<String>,
}

struct Login {
    id: String,
    verification_url: String,
    user_code: String,
    waiter: JoinHandle<()>,
}

impl Drop for Login {
    fn drop(&mut self) {
        self.waiter.abort();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    connected: bool,
    account: Option<String>,
    login_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    login: Option<LoginStart>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStart {
    pub login_id: String,
    pub verification_url: String,
    pub user_code: String,
}

#[derive(Deserialize)]
struct DeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_in: Option<u64>,
    interval: Option<f64>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

fn now_secs() -> u64 {
    crate::now_ms() / 1000
}

impl GrokService {
    pub fn load(data_dir: &Path) -> anyhow::Result<Arc<Self>> {
        Self::load_with_issuer(data_dir, ISSUER)
    }

    pub fn load_or_unavailable(data_dir: &Path) -> anyhow::Result<Arc<Self>> {
        Self::load(data_dir).or_else(|error| {
            Self::from_state(
                SealedFile::new(data_dir.join(STORE_FILE), os_key_store()),
                Store {
                    version: 1,
                    users: HashMap::new(),
                },
                ISSUER,
                Some(format!(
                    "Local Grok storage is unavailable: {error:#}. Preserve {STORE_FILE} in the Sprocket data directory and repair or restore it, then restart Sprocket. Other providers remain available."
                )),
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

    pub(crate) fn load_with_issuer(data_dir: &Path, issuer: &str) -> anyhow::Result<Arc<Self>> {
        let file = SealedFile::new(data_dir.join(STORE_FILE), os_key_store());
        let state: Store = match file.read().context("Could not read local Grok state")? {
            Some(bytes) => {
                serde_json::from_slice(&bytes).context("Could not read local Grok state.")?
            }
            None => Store {
                version: 1,
                users: HashMap::new(),
            },
        };
        ensure!(state.version == 1, "Unsupported local Grok state version.");
        Self::from_state(file, state, issuer, None)
    }

    fn from_state(
        file: SealedFile,
        state: Store,
        issuer: &str,
        storage_error: Option<String>,
    ) -> anyhow::Result<Arc<Self>> {
        Ok(Arc::new(Self {
            state: Arc::new(Mutex::new(state)),
            file: Arc::new(file),
            issuer: issuer.trim_end_matches('/').to_owned(),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(20))
                .build()?,
            logins: Arc::new(Mutex::new(HashMap::new())),
            login_errors: Arc::new(Mutex::new(HashMap::new())),
            refreshes: Arc::new(Mutex::new(HashMap::new())),
            storage_error,
        }))
    }

    async fn persist(&self, state: &Store) -> anyhow::Result<()> {
        self.require_storage()?;
        write_store(&self.file, state).await
    }

    async fn refresh_lock(&self, user: &str) -> Arc<Mutex<()>> {
        let mut refreshes = self.refreshes.lock().await;
        Arc::clone(refreshes.entry(user.to_owned()).or_default())
    }

    pub async fn status(&self, user: &str) -> anyhow::Result<ServiceStatus> {
        let account = self.state.lock().await.users.get(user).cloned();
        let login = self.logins.lock().await.get(user).map(|login| LoginStart {
            login_id: login.id.clone(),
            verification_url: login.verification_url.clone(),
            user_code: login.user_code.clone(),
        });
        let login_error = self.login_errors.lock().await.get(user).cloned();
        Ok(ServiceStatus {
            connected: account
                .as_ref()
                .is_some_and(|account| !account.refresh_token.is_empty()),
            account: account.and_then(|account| account.email),
            login_available: self.available(),
            error: self.storage_error.clone().or(login_error),
            login,
        })
    }

    pub async fn start_login(&self, user: &str) -> anyhow::Result<LoginStart> {
        self.require_storage()?;
        ensure!(
            !user.is_empty() && user.len() <= 256,
            "Invalid Sprocket account."
        );
        self.login_errors.lock().await.remove(user);
        let device = self.request_device_code().await?;
        let login_id = Uuid::new_v4().to_string();
        let verification_url = device
            .verification_uri_complete
            .clone()
            .unwrap_or_else(|| device.verification_uri.clone());
        let user_code = device.user_code.clone();
        let expires_at = now_secs().saturating_add(device.expires_in.unwrap_or(300).max(30));
        let started = LoginStart {
            login_id: login_id.clone(),
            verification_url: verification_url.clone(),
            user_code: user_code.clone(),
        };
        let mut logins = self.logins.lock().await;
        let waiter = self.spawn_poll(
            user.to_owned(),
            login_id.clone(),
            device.device_code,
            expires_at,
            poll_interval(device.interval),
        );
        logins.insert(
            user.to_owned(),
            Login {
                id: login_id,
                verification_url,
                user_code,
                waiter,
            },
        );
        Ok(started)
    }

    pub async fn cancel_login(&self, user: &str, login_id: &str) {
        let mut logins = self.logins.lock().await;
        if logins.get(user).is_some_and(|login| login.id == login_id) {
            logins.remove(user);
        }
        self.login_errors.lock().await.remove(user);
    }

    pub async fn disconnect(&self, user: &str) -> anyhow::Result<Option<String>> {
        let refresh_lock = self.refresh_lock(user).await;
        let _refresh = refresh_lock.lock().await;
        self.logins.lock().await.remove(user);
        self.login_errors.lock().await.remove(user);
        let refresh = {
            let mut state = self.state.lock().await;
            let removed = state.users.remove(user);
            if let Err(error) = self.persist(&state).await {
                if let Some(account) = removed {
                    state.users.insert(user.to_owned(), account);
                }
                return Err(error);
            }
            removed.map(|account| account.refresh_token)
        };
        let mut warning = None;
        if let Some(refresh) = refresh
            && let Err(error) = self.revoke(&refresh).await
        {
            warning = Some(format!(
                "Signed out of Sprocket. xAI could not revoke the saved session: {error:#}."
            ));
        }
        Ok(warning)
    }

    pub fn for_user(self: &Arc<Self>, user: String) -> Arc<dyn GrokCredentials> {
        Arc::new(UserCredentials {
            service: Arc::clone(self),
            user,
        })
    }

    async fn credential_for(&self, user: &str) -> anyhow::Result<GrokAccess> {
        self.require_storage()?;
        let refresh = self.refresh_lock(user).await.lock_owned().await;
        let account = self
            .state
            .lock()
            .await
            .users
            .get(user)
            .cloned()
            .context("Connect Grok locally in Settings before starting a run.")?;
        if account.expires_at > now_secs().saturating_add(REFRESH_SKEW_SECS) {
            return Ok(access(&account));
        }
        let expected_refresh = account.refresh_token.clone();
        let tokens = self.refresh(&expected_refresh).await?;
        let mut state = Arc::clone(&self.state).lock_owned().await;
        match state.users.get(user) {
            Some(current) if current.refresh_token == expected_refresh => {}
            Some(current) => return Ok(access(current)),
            None => bail!("Connect Grok locally in Settings before starting a run."),
        }
        state.users.insert(user.to_owned(), tokens.clone());
        commit_store(Arc::clone(&self.file), state, refresh).await?;
        Ok(access(&tokens))
    }

    fn spawn_poll(
        &self,
        user: String,
        login_id: String,
        device_code: String,
        expires_at: u64,
        interval: Duration,
    ) -> JoinHandle<()> {
        let client = self.client.clone();
        let issuer = self.issuer.clone();
        let state = Arc::clone(&self.state);
        let file = Arc::clone(&self.file);
        let logins = Arc::clone(&self.logins);
        let login_errors = Arc::clone(&self.login_errors);
        tokio::spawn(async move {
            let result = poll_device_token(&client, &issuer, &device_code, expires_at, interval)
                .await
                .and_then(tokens_from_response);
            match result {
                Ok(tokens) => {
                    let logins = logins.lock().await;
                    if logins.get(&user).is_some_and(|login| login.id == login_id)
                        && let Err(error) = persist_account(&state, &file, &user, tokens).await
                    {
                        login_errors
                            .lock()
                            .await
                            .insert(user.clone(), format!("{error:#}"));
                    }
                }
                Err(error) => {
                    login_errors
                        .lock()
                        .await
                        .insert(user.clone(), format!("{error:#}"));
                }
            }
            let mut logins = logins.lock().await;
            if logins.get(&user).is_some_and(|login| login.id == login_id)
                && let Some(mut login) = logins.remove(&user)
            {
                // The waiter is this task; dropping would abort it after the work is done.
                std::mem::forget(std::mem::replace(&mut login.waiter, tokio::spawn(async {})));
            }
        })
    }

    async fn request_device_code(&self) -> anyhow::Result<DeviceCode> {
        let response = self
            .client
            .post(format!("{}/oauth2/device/code", self.issuer))
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .form(&[
                ("client_id", CLIENT_ID),
                ("scope", SCOPE),
                ("referrer", "sprocket"),
            ])
            .send()
            .await
            .context("Could not start Grok sign-in.")?;
        let status = response.status();
        let body = response
            .text()
            .await
            .context("Could not start Grok sign-in.")?;
        ensure!(
            status.is_success(),
            "xAI rejected Grok sign-in ({status}): {body}"
        );
        serde_json::from_str(&body).context("xAI returned an invalid device-code response.")
    }

    async fn refresh(&self, refresh_token: &str) -> anyhow::Result<Account> {
        tokens_from_response(
            post_token(
                &self.client,
                &self.issuer,
                &[
                    ("grant_type", "refresh_token"),
                    ("client_id", CLIENT_ID),
                    ("refresh_token", refresh_token),
                ],
            )
            .await?,
        )
    }

    async fn revoke(&self, refresh_token: &str) -> anyhow::Result<()> {
        let response = self
            .client
            .post(format!("{}/oauth2/revoke", self.issuer))
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .form(&[
                ("token", refresh_token),
                ("token_type_hint", "refresh_token"),
                ("client_id", CLIENT_ID),
            ])
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .context("Could not revoke the Grok session.")?;
        if response.status().is_success() || response.status().as_u16() == 400 {
            return Ok(());
        }
        bail!("xAI revocation failed ({})", response.status())
    }
}

struct UserCredentials {
    service: Arc<GrokService>,
    user: String,
}

impl GrokCredentials for UserCredentials {
    fn credential(&self) -> BoxFuture<'_, anyhow::Result<GrokAccess>> {
        Box::pin(self.service.credential_for(&self.user))
    }
}

fn access(account: &Account) -> GrokAccess {
    GrokAccess {
        access_token: account.access_token.clone(),
        expires_at: account.expires_at.saturating_mul(1000),
    }
}

fn poll_interval(interval: Option<f64>) -> Duration {
    let seconds = interval
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(5.0);
    Duration::from_secs_f64(seconds)
}

async fn post_token(
    client: &reqwest::Client,
    issuer: &str,
    fields: &[(&str, &str)],
) -> anyhow::Result<TokenResponse> {
    let response = client
        .post(format!("{issuer}/oauth2/token"))
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .form(fields)
        .send()
        .await
        .context("Could not contact xAI.")?;
    let status = response.status();
    let body = response
        .text()
        .await
        .context("Could not read xAI's reply.")?;
    let parsed = serde_json::from_str::<TokenResponse>(&body).unwrap_or(TokenResponse {
        access_token: None,
        refresh_token: None,
        expires_in: None,
        error: Some(format!("http_{}", status.as_u16())),
        error_description: Some(body),
    });
    if status.is_success()
        || matches!(
            parsed.error.as_deref(),
            Some("authorization_pending" | "slow_down")
        )
    {
        return Ok(parsed);
    }
    let detail = parsed
        .error_description
        .or(parsed.error)
        .unwrap_or_else(|| status.to_string());
    bail!("xAI token request failed ({status}): {detail}")
}

async fn poll_device_token(
    client: &reqwest::Client,
    issuer: &str,
    device_code: &str,
    expires_at: u64,
    mut interval: Duration,
) -> anyhow::Result<TokenResponse> {
    loop {
        if now_secs() >= expires_at {
            bail!("Grok sign-in timed out. Start sign-in again.");
        }
        let response = post_token(
            client,
            issuer,
            &[
                ("grant_type", DEVICE_GRANT),
                ("client_id", CLIENT_ID),
                ("device_code", device_code),
            ],
        )
        .await?;
        match response.error.as_deref() {
            None if response.access_token.is_some() => return Ok(response),
            Some("authorization_pending") | None => tokio::time::sleep(interval).await,
            Some("slow_down") => {
                interval += Duration::from_secs(5);
                tokio::time::sleep(interval).await;
            }
            Some("access_denied" | "authorization_denied") => {
                bail!("Grok sign-in was denied.")
            }
            Some("expired_token") => bail!("Grok sign-in expired. Start sign-in again."),
            Some(error) => {
                let detail = response.error_description.as_deref().unwrap_or(error);
                bail!("Grok sign-in failed: {detail}");
            }
        }
    }
}

fn tokens_from_response(response: TokenResponse) -> anyhow::Result<Account> {
    let access_token = response
        .access_token
        .filter(|token| !token.is_empty())
        .context("xAI did not return an access token.")?;
    let refresh_token = response
        .refresh_token
        .filter(|token| !token.is_empty())
        .context("xAI did not return a refresh token.")?;
    let expires_at = expiration(&access_token, response.expires_in);
    Ok(Account {
        email: jwt_claim(&access_token, "email"),
        subject: jwt_claim(&access_token, "sub"),
        access_token,
        refresh_token,
        expires_at,
    })
}

fn expiration(access_token: &str, expires_in: Option<u64>) -> u64 {
    if let Some(seconds) = expires_in.filter(|value| *value > 0) {
        return now_secs().saturating_add(seconds);
    }
    jwt_claim(access_token, "exp")
        .and_then(|value| value.parse().ok())
        .unwrap_or_else(|| now_secs().saturating_add(3600))
}

fn jwt_claim(token: &str, claim: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let padding = (4 - payload.len() % 4) % 4;
    let decoded = base64::Engine::decode(
        &base64::engine::general_purpose::URL_SAFE,
        format!("{payload}{}", "=".repeat(padding)),
    )
    .ok()?;
    let value: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    match &value[claim] {
        serde_json::Value::String(text) if !text.is_empty() => Some(text.clone()),
        serde_json::Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

async fn persist_account(
    state: &Mutex<Store>,
    file: &Arc<SealedFile>,
    user: &str,
    tokens: Account,
) -> anyhow::Result<()> {
    let mut stored = state.lock().await;
    stored.users.insert(user.to_owned(), tokens);
    write_store(file, &stored).await
}

/// Holds refresh and store locks until the write finishes, even if the caller is cancelled.
async fn commit_store(
    file: Arc<SealedFile>,
    state: OwnedMutexGuard<Store>,
    refresh: OwnedMutexGuard<()>,
) -> anyhow::Result<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let result = write_store(&file, &state).await;
        drop(state);
        drop(refresh);
        let _ = tx.send(result);
    });
    rx.await.context("Grok storage task stopped.")?
}

async fn write_store(file: &Arc<SealedFile>, store: &Store) -> anyhow::Result<()> {
    let bytes = serde_json::to_vec(store)?;
    let file = Arc::clone(file);
    tokio::task::spawn_blocking(move || file.write(&bytes))
        .await
        .context("Grok storage task stopped.")?
        .context("Could not save local Grok credentials.")
}

#[cfg(test)]
mod tests;
