use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use axum::Json;
use axum::http::StatusCode;
use axum::routing::post;

use super::*;

impl NativeAuthManager {
    async fn access_token(self: &Arc<Self>, force_refresh: bool) -> anyhow::Result<String> {
        self.browser_session(force_refresh)
            .await?
            .map(|session| session.access_token)
            .context(NATIVE_SESSION_SIGNED_OUT)
    }
}

#[derive(Default)]
struct MemoryRefreshTokenStore {
    token: std::sync::Mutex<Option<String>>,
    fail_save: AtomicBool,
    fail_clear: AtomicBool,
    fail_load: AtomicBool,
    save_to_file: AtomicBool,
}

impl MemoryRefreshTokenStore {
    fn empty() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn with_token(token: &str) -> Arc<Self> {
        Arc::new(Self {
            token: std::sync::Mutex::new(Some(token.to_string())),
            fail_save: AtomicBool::new(false),
            fail_clear: AtomicBool::new(false),
            fail_load: AtomicBool::new(false),
            save_to_file: AtomicBool::new(false),
        })
    }

    fn token(&self) -> Option<String> {
        self.token.lock().unwrap().clone()
    }
}

impl RefreshTokenStore for MemoryRefreshTokenStore {
    fn load(&self) -> anyhow::Result<Option<String>> {
        if self.fail_load.load(Ordering::SeqCst) {
            anyhow::bail!("credential store unavailable");
        }
        Ok(self.token())
    }

    fn save(&self, refresh_token: &str) -> anyhow::Result<CredentialStore> {
        if self.fail_save.load(Ordering::SeqCst) {
            anyhow::bail!("credential store unavailable");
        }
        *self.token.lock().unwrap() = Some(refresh_token.to_string());
        Ok(if self.save_to_file.load(Ordering::SeqCst) {
            CredentialStore::File
        } else {
            CredentialStore::Keyring
        })
    }

    fn clear(&self) -> anyhow::Result<()> {
        if self.fail_clear.load(Ordering::SeqCst) {
            anyhow::bail!("credential deletion failed");
        }
        *self.token.lock().unwrap() = None;
        Ok(())
    }
}

fn access_token(expires_at: u64) -> String {
    let claims = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{expires_at}}}"#));
    format!("e30.{claims}.signature")
}

fn native_user() -> NativeUser {
    NativeUser {
        id: "user_123".to_string(),
        email: "ada@example.com".to_string(),
        first_name: Some("Ada".to_string()),
        last_name: Some("Lovelace".to_string()),
        profile_picture_url: None,
    }
}

fn authentication_response(access_token: String, refresh_token: &str) -> AuthenticateResponse {
    serde_json::from_value(serde_json::json!({
        "user": {
            "object": "user",
            "id": "user_123",
            "first_name": "Ada",
            "last_name": "Lovelace",
            "profile_picture_url": null,
            "email": "ada@example.com",
            "email_verified": true,
            "external_id": null,
            "metadata": null,
            "last_sign_in_at": null,
            "locale": null,
            "created_at": "2025-01-01T00:00:00Z",
            "updated_at": "2025-01-01T00:00:00Z"
        },
        "organization_id": null,
        "authkit_authorization_code": null,
        "access_token": access_token,
        "refresh_token": refresh_token,
        "authentication_method": null,
        "impersonator": null,
        "oauth_tokens": null
    }))
    .expect("authentication response")
}

async fn manager_with_handler<H>(
    store: Arc<MemoryRefreshTokenStore>,
    handler: H,
) -> Arc<NativeAuthManager>
where
    H: Fn(serde_json::Value) -> (StatusCode, serde_json::Value) + Clone + Send + Sync + 'static,
{
    manager_with_delayed_handler(store, Duration::ZERO, handler).await
}

async fn manager_with_delayed_handler<H>(
    store: Arc<MemoryRefreshTokenStore>,
    delay: Duration,
    handler: H,
) -> Arc<NativeAuthManager>
where
    H: Fn(serde_json::Value) -> (StatusCode, serde_json::Value) + Clone + Send + Sync + 'static,
{
    let app = axum::Router::new().route("/user_management/authorize/device", post(|| async {
        Json(serde_json::json!({
            "device_code": "private-device-code", "user_code": "ABCD-EFGH",
            "verification_uri": "https://auth.example.test/device", "expires_in": 300, "interval": 1
        }))
    })).route(
        "/user_management/authenticate",
        post(move |Json(body): Json<serde_json::Value>| {
            let handler = handler.clone();
            async move {
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                let (status, body) = handler(body);
                (status, Json(body))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("mock listener");
    let address = listener.local_addr().expect("mock address");
    tokio::spawn(async move {
        axum::serve(listener, app)
            .await
            .expect("mock WorkOS server");
    });
    let client = WorkOsClient::builder()
        .client_id("client_test")
        .base_url(format!("http://{address}"))
        .build();
    NativeAuthManager::with_client(client, "http://127.0.0.1/callback".to_string(), store)
}

async fn manager_with_response(
    store: Arc<MemoryRefreshTokenStore>,
    status: StatusCode,
    body: serde_json::Value,
) -> Arc<NativeAuthManager> {
    manager_with_handler(store, move |_| (status, body.clone())).await
}

#[tokio::test]
async fn require_user_rejects_a_different_native_identity() {
    let manager = manager_with_response(
        MemoryRefreshTokenStore::with_token("refresh-old"),
        StatusCode::OK,
        serde_json::to_value(authentication_response(
            access_token(unix_time_secs() + 3_600),
            "refresh-new",
        ))
        .unwrap(),
    )
    .await;

    manager.require_user("user_123").await.unwrap();
    assert_eq!(
        manager
            .require_user("user_456")
            .await
            .unwrap_err()
            .to_string(),
        "native and browser sessions belong to different users"
    );
}

#[tokio::test]
async fn user_bound_fetcher_rejects_an_account_transition() {
    let manager = Arc::new(
        manager_with_response(
            MemoryRefreshTokenStore::with_token("refresh-old"),
            StatusCode::OK,
            serde_json::to_value(authentication_response(
                access_token(unix_time_secs() + 3_600),
                "refresh-new",
            ))
            .unwrap(),
        )
        .await,
    );
    let fetcher = manager.auth_token_fetcher_for_user("user_123".to_string());

    fetcher(false).await.unwrap();
    manager.session.lock().await.user.as_mut().unwrap().id = "user_456".to_string();

    assert_eq!(
        fetcher(false).await.unwrap_err().to_string(),
        "native and browser sessions belong to different users"
    );
}

#[tokio::test]
async fn signed_out_fetcher_returns_a_terminal_auth_error() {
    let manager = NativeAuthManager::configured_for_test(
        NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        "http://127.0.0.1/callback".to_string(),
    );
    let fetcher = manager.auth_token_fetcher_for_user("user_123".to_string());
    assert!(fetcher(false).await.unwrap_err().is::<AuthSignedOut>());
}

#[tokio::test]
async fn failed_code_exchange_reports_why_sign_in_failed() {
    let store = MemoryRefreshTokenStore::empty();
    store.fail_save.store(true, Ordering::SeqCst);
    let manager = manager_with_response(
        store,
        StatusCode::OK,
        serde_json::to_value(authentication_response(
            access_token(unix_time_secs() + 3_600),
            "refresh-new",
        ))
        .unwrap(),
    )
    .await;
    let login = manager
        .start_login("paired-session", NativeLoginFlow::SignIn)
        .await
        .unwrap();

    assert!(
        manager
            .complete_login("authorization-code", &login.login_id)
            .await
            .is_err()
    );
    assert_eq!(
        manager
            .login_status("paired-session", &login.login_id)
            .await,
        NativeLoginStatus::Failed {
            error: "credential store unavailable".to_string()
        }
    );
}

#[tokio::test]
async fn persist_failure_serves_the_session_from_memory_and_retries_the_save() {
    let store = MemoryRefreshTokenStore::with_token("refresh-old");
    let manager = NativeAuthManager::with_store(
        NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        "http://127.0.0.1/callback".to_string(),
        store.clone(),
    );
    store.fail_save.store(true, Ordering::SeqCst);
    let expected_access_token = access_token(unix_time_secs() + 3_600);

    manager
        .accept_authentication(authentication_response(
            expected_access_token.clone(),
            "refresh-new",
        ))
        .await
        .expect("a failed save keeps the session");

    assert_eq!(store.token().as_deref(), Some("refresh-old"));
    let session = manager
        .browser_session(false)
        .await
        .expect("the in-memory session is served while the store fails")
        .expect("session remains signed in");
    assert_eq!(session.access_token, expected_access_token);
    assert_eq!(store.token().as_deref(), Some("refresh-old"));

    store.fail_save.store(false, Ordering::SeqCst);
    manager
        .browser_session(false)
        .await
        .expect("the next request retries the save without contacting WorkOS")
        .expect("session remains signed in");

    assert_eq!(store.token().as_deref(), Some("refresh-new"));
}

#[tokio::test]
async fn forced_refresh_does_not_return_a_rejected_token_after_transient_failure() {
    let store = MemoryRefreshTokenStore::with_token("refresh-current");
    let manager = manager_with_response(
        Arc::clone(&store),
        StatusCode::SERVICE_UNAVAILABLE,
        serde_json::json!({ "error": "unavailable" }),
    )
    .await;
    manager
        .accept_authentication(authentication_response(
            access_token(unix_time_secs() + 3_600),
            "refresh-current",
        ))
        .await
        .unwrap();

    let current_access_token = manager
        .session
        .lock()
        .await
        .access_token
        .as_ref()
        .unwrap()
        .value
        .clone();
    assert!(manager.access_token(true).await.is_err());
    assert_eq!(
        manager.access_token(false).await.unwrap(),
        current_access_token
    );
    assert_eq!(store.token().as_deref(), Some("refresh-current"));
}

#[tokio::test]
async fn cancelling_a_token_consumer_does_not_cancel_refresh_rotation() {
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let app = axum::Router::new().route(
        "/user_management/authenticate",
        post({
            let started = Arc::clone(&started);
            let release = Arc::clone(&release);
            move || {
                let started = Arc::clone(&started);
                let release = Arc::clone(&release);
                async move {
                    started.notify_one();
                    release.notified().await;
                    Json(authentication_response(
                        access_token(unix_time_secs() + 3_600),
                        "rotated",
                    ))
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let store = MemoryRefreshTokenStore::with_token("old");
    let manager = NativeAuthManager::with_client(
        WorkOsClient::builder()
            .client_id("client_test")
            .base_url(format!("http://{address}"))
            .build(),
        "http://127.0.0.1/callback".to_string(),
        store.clone(),
    );
    let request = tokio::spawn({
        let manager = Arc::clone(&manager);
        async move { manager.browser_session(false).await }
    });
    timeout(Duration::from_secs(2), started.notified())
        .await
        .unwrap();
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());
    release.notify_one();
    let session = timeout(Duration::from_secs(2), manager.browser_session(false))
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(session.user, native_user());
    assert_eq!(store.token().as_deref(), Some("rotated"));
    server.abort();
}

#[tokio::test]
async fn failed_credential_deletion_keeps_the_user_signed_in() {
    let store = MemoryRefreshTokenStore::with_token("refresh-current");
    let manager = NativeAuthManager::with_store(
        NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        "http://127.0.0.1/callback".to_string(),
        store.clone(),
    );
    manager
        .accept_authentication(authentication_response(
            access_token(unix_time_secs() + 3_600),
            "refresh-current",
        ))
        .await
        .unwrap();
    store.fail_clear.store(true, Ordering::SeqCst);

    assert!(manager.sign_out().await.is_err());
    let session = manager.browser_session(false).await.unwrap().unwrap();
    assert_eq!(session.user.id, "user_123");
    assert_eq!(store.token().as_deref(), Some("refresh-current"));
}

#[tokio::test]
async fn browser_session_is_none_when_signed_out() {
    let manager = NativeAuthManager::with_store(
        NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        "http://127.0.0.1/callback".to_string(),
        MemoryRefreshTokenStore::empty(),
    );

    assert!(manager.browser_session(false).await.unwrap().is_none());
    assert!(matches!(
        manager.status().await,
        NativeLoginStatus::SignedOut
    ));
}

#[tokio::test]
async fn browser_session_is_none_after_a_terminal_refresh_failure() {
    let store = MemoryRefreshTokenStore::with_token("expired-refresh");
    let manager = manager_with_response(
        Arc::clone(&store),
        StatusCode::BAD_REQUEST,
        serde_json::json!({
            "error": "invalid_grant",
            "error_description": "refresh token expired"
        }),
    )
    .await;

    assert!(manager.browser_session(false).await.unwrap().is_none());
    assert_eq!(store.token(), None);
    assert!(matches!(
        manager.status().await,
        NativeLoginStatus::SignedOut
    ));
}

#[tokio::test]
async fn browser_session_errors_when_the_credential_store_cannot_load() {
    let store = MemoryRefreshTokenStore::with_token("refresh-current");
    store.fail_load.store(true, Ordering::SeqCst);
    let manager = NativeAuthManager::with_store(
        NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        "http://127.0.0.1/callback".to_string(),
        store,
    );

    assert!(
        manager
            .browser_session(false)
            .await
            .expect_err("store outage is transient")
            .to_string()
            .contains("credential store unavailable")
    );
    assert!(matches!(
        manager.status().await,
        NativeLoginStatus::Unavailable { .. }
    ));
}

#[tokio::test]
async fn status_does_not_trust_a_stale_in_memory_user() {
    let manager = manager_with_response(
        MemoryRefreshTokenStore::with_token("expired-refresh"),
        StatusCode::BAD_REQUEST,
        serde_json::json!({
            "error": "invalid_grant",
            "error_description": "refresh token expired"
        }),
    )
    .await;
    {
        let mut session = manager.session.lock().await;
        session.user = Some(native_user());
        session.access_token = Some(AccessToken {
            value: access_token(unix_time_secs().saturating_sub(30)),
            expires_at: unix_time_secs().saturating_sub(30),
        });
    }

    assert!(matches!(
        manager.status().await,
        NativeLoginStatus::SignedOut
    ));
    assert!(manager.browser_session(false).await.unwrap().is_none());
}

#[tokio::test]
async fn status_reports_unavailable_when_a_stale_user_cannot_refresh() {
    let manager = manager_with_response(
        MemoryRefreshTokenStore::with_token("refresh-current"),
        StatusCode::SERVICE_UNAVAILABLE,
        serde_json::json!({ "error": "unavailable" }),
    )
    .await;
    {
        let mut session = manager.session.lock().await;
        session.user = Some(native_user());
        session.access_token = Some(AccessToken {
            value: access_token(unix_time_secs().saturating_sub(30)),
            expires_at: unix_time_secs().saturating_sub(30),
        });
    }

    assert!(matches!(
        manager.status().await,
        NativeLoginStatus::Unavailable { .. }
    ));
    assert!(manager.browser_session(false).await.is_err());
}

#[tokio::test]
async fn refresh_after_persist_failure_uses_the_rotated_token() {
    let store = MemoryRefreshTokenStore::with_token("refresh-old");
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let expected_access_token = access_token(unix_time_secs() + 3_600);
    let manager = manager_with_handler(Arc::clone(&store), {
        let seen = Arc::clone(&seen);
        let expected_access_token = expected_access_token.clone();
        move |body| {
            seen.lock().unwrap().push(
                body["refresh_token"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
            );
            (
                StatusCode::OK,
                serde_json::to_value(authentication_response(
                    expected_access_token.clone(),
                    "refresh-newer",
                ))
                .unwrap(),
            )
        }
    })
    .await;
    store.fail_save.store(true, Ordering::SeqCst);
    manager
        .accept_authentication(authentication_response(
            access_token(unix_time_secs() + 30),
            "refresh-new",
        ))
        .await
        .expect("rotation is remembered when the save fails");
    store.fail_save.store(false, Ordering::SeqCst);

    let session = manager
        .browser_session(false)
        .await
        .unwrap()
        .expect("session recovers with the rotated refresh token");

    assert_eq!(session.access_token, expected_access_token);
    assert_eq!(seen.lock().unwrap().as_slice(), ["refresh-new"]);
    assert_eq!(store.token().as_deref(), Some("refresh-newer"));
}

#[tokio::test]
async fn queued_force_refresh_reuses_a_completed_rotation() {
    let store = MemoryRefreshTokenStore::with_token("refresh-current");
    let requests = Arc::new(AtomicUsize::new(0));
    let expected_access_token = access_token(unix_time_secs() + 3_600);
    let manager = manager_with_delayed_handler(Arc::clone(&store), Duration::from_millis(25), {
        let requests = Arc::clone(&requests);
        let expected_access_token = expected_access_token.clone();
        move |_| {
            requests.fetch_add(1, Ordering::SeqCst);
            (
                StatusCode::OK,
                serde_json::to_value(authentication_response(
                    expected_access_token.clone(),
                    "refresh-new",
                ))
                .unwrap(),
            )
        }
    })
    .await;
    manager
        .accept_authentication(authentication_response(
            access_token(unix_time_secs() + 3_600),
            "refresh-current",
        ))
        .await
        .unwrap();
    let manager = Arc::new(manager);

    let first_manager = Arc::clone(&manager);
    let second_manager = Arc::clone(&manager);
    let (first, second) = tokio::join!(
        first_manager.browser_session(true),
        second_manager.browser_session(true)
    );

    let first = first.unwrap().expect("forced refresh stays signed in");
    let second = second
        .unwrap()
        .expect("queued force refresh stays signed in");
    assert_eq!(first.access_token, expected_access_token);
    assert_eq!(second.access_token, expected_access_token);
    assert_eq!(requests.load(Ordering::SeqCst), 1);
    assert_eq!(store.token().as_deref(), Some("refresh-new"));
}
