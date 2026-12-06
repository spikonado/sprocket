use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use base64::Engine;

use super::*;

#[derive(Clone)]
struct Issuer {
    inner: Arc<StdMutex<IssuerState>>,
    hold_refresh: Arc<tokio::sync::Mutex<bool>>,
    refresh_started: Arc<tokio::sync::Notify>,
}

struct IssuerState {
    device: serde_json::Value,
    tokens: Vec<(u16, serde_json::Value)>,
    revoke_status: u16,
    requests: Vec<String>,
}

impl Issuer {
    fn new() -> Self {
        Self {
            inner: Arc::new(StdMutex::new(IssuerState {
                device: serde_json::json!({
                    "device_code": "device",
                    "user_code": "ABCD-EFGH",
                    "verification_uri": "https://auth.x.ai/device",
                    "verification_uri_complete": "https://auth.x.ai/device?user_code=ABCD-EFGH",
                    "expires_in": 300,
                    "interval": 0.01
                }),
                tokens: vec![(200, token_body("access-1", "refresh-1", 3600))],
                revoke_status: 200,
                requests: Vec::new(),
            })),
            hold_refresh: Arc::new(tokio::sync::Mutex::new(false)),
            refresh_started: Arc::new(tokio::sync::Notify::new()),
        }
    }

    async fn hold_next_refresh(&self) {
        *self.hold_refresh.lock().await = true;
    }

    async fn release_refresh(&self) {
        *self.hold_refresh.lock().await = false;
    }

    fn requests(&self) -> Vec<String> {
        self.inner.lock().unwrap().requests.clone()
    }

    fn push_token(&self, status: u16, body: serde_json::Value) {
        self.inner.lock().unwrap().tokens.push((status, body));
    }

    fn set_tokens(&self, tokens: Vec<(u16, serde_json::Value)>) {
        self.inner.lock().unwrap().tokens = tokens;
    }
}

fn token_body(access: &str, refresh: &str, expires_in: u64) -> serde_json::Value {
    serde_json::json!({
        "access_token": access,
        "refresh_token": refresh,
        "expires_in": expires_in,
        "token_type": "Bearer"
    })
}

fn pending() -> serde_json::Value {
    serde_json::json!({"error": "authorization_pending"})
}

async fn handle(State(issuer): State<Issuer>, request: Request) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let body = axum::body::to_bytes(request.into_body(), 64 * 1024)
        .await
        .unwrap_or_else(|_| Bytes::new());
    let form = String::from_utf8_lossy(&body).into_owned();
    {
        let mut state = issuer.inner.lock().unwrap();
        state.requests.push(format!("{method} {path} {form}"));
        if path.ends_with("/oauth2/device/code") {
            return json_response(200, state.device.clone());
        }
        if path.ends_with("/oauth2/revoke") {
            return json_response(state.revoke_status, serde_json::json!({}));
        }
    }
    if path.ends_with("/oauth2/token") {
        if form.contains("grant_type=refresh_token") {
            issuer.refresh_started.notify_waiters();
            loop {
                if !*issuer.hold_refresh.lock().await {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
        let mut state = issuer.inner.lock().unwrap();
        let (status, body) = if state.tokens.len() == 1 {
            state.tokens[0].clone()
        } else {
            state.tokens.remove(0)
        };
        return json_response(status, body);
    }
    json_response(404, serde_json::json!({"error": "not_found"}))
}

fn json_response(status: u16, body: serde_json::Value) -> Response {
    Response::builder()
        .status(StatusCode::from_u16(status).unwrap())
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(axum::body::Body::from(body.to_string()))
        .unwrap()
}

async fn serve(issuer: Issuer) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/oauth2/device/code", post(handle))
        .route("/oauth2/token", post(handle))
        .route("/oauth2/revoke", post(handle))
        .fallback(handle)
        .with_state(issuer);
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{addr}"), task)
}

async fn connected(service: &GrokService, user: &str) -> ServiceStatus {
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let status = service.status(user).await.unwrap();
            if status.login.is_none() && (status.connected || status.error.is_some()) {
                return status;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("login finished")
}

#[tokio::test]
async fn device_login_stores_tokens_and_survives_reload() {
    let issuer = Issuer::new();
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    let started = service.start_login("user-a").await.unwrap();
    assert_eq!(started.user_code, "ABCD-EFGH");
    assert!(started.verification_url.contains("ABCD-EFGH"));
    let status = connected(&service, "user-a").await;
    assert!(status.connected);
    assert!(status.login.is_none());
    let access = service
        .for_user("user-a".into())
        .credential()
        .await
        .unwrap();
    assert_eq!(access.access_token, "access-1");
    let reloaded = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    let again = reloaded
        .for_user("user-a".into())
        .credential()
        .await
        .unwrap();
    assert_eq!(again.access_token, "access-1");
    let requests = issuer.requests();
    assert!(
        requests
            .iter()
            .any(|request| request.starts_with("POST /oauth2/device/code")
                && request.contains("client_id=b1a00492-073a-47ea-816f-4c329264a828")
                && request.contains("referrer=sprocket"))
    );
}

#[tokio::test]
async fn waits_through_authorization_pending() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![
        (400, pending()),
        (200, token_body("access-2", "refresh-2", 3600)),
    ]);
    let (url, _server) = serve(issuer).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    let status = connected(&service, "user-a").await;
    assert!(status.connected);
    assert_eq!(
        service
            .for_user("user-a".into())
            .credential()
            .await
            .unwrap()
            .access_token,
        "access-2"
    );
}

#[tokio::test]
async fn denied_login_surfaces_an_error() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![(400, serde_json::json!({"error": "access_denied"}))]);
    let (url, _server) = serve(issuer).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    let status = connected(&service, "user-a").await;
    assert!(!status.connected);
    assert!(
        status
            .error
            .unwrap_or_default()
            .to_lowercase()
            .contains("denied")
    );
}

#[tokio::test]
async fn refresh_rotates_tokens_when_the_access_token_is_expiring() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![(200, token_body("access-old", "refresh-old", 1))]);
    issuer.push_token(200, token_body("access-new", "refresh-new", 3600));
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    connected(&service, "user-a").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let access = service
        .for_user("user-a".into())
        .credential()
        .await
        .unwrap();
    assert_eq!(access.access_token, "access-new");
    assert!(
        issuer
            .requests()
            .iter()
            .any(|request| request.contains("grant_type=refresh_token")
                && request.contains("refresh_token=refresh-old"))
    );
}

#[tokio::test]
async fn concurrent_refreshes_exchange_a_refresh_token_once() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![(200, token_body("access-old", "refresh-old", 1))]);
    issuer.push_token(200, token_body("access-new", "refresh-new", 3600));
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    connected(&service, "user-a").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let credentials = service.for_user("user-a".into());
    let (a, b) = tokio::join!(credentials.credential(), credentials.credential());
    assert_eq!(a.unwrap().access_token, "access-new");
    assert_eq!(b.unwrap().access_token, "access-new");
    let refreshes = issuer
        .requests()
        .into_iter()
        .filter(|request| request.contains("grant_type=refresh_token"))
        .count();
    assert_eq!(refreshes, 1);
}

#[tokio::test]
async fn refresh_does_not_restore_a_disconnected_account() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![(200, token_body("access-old", "refresh-old", 1))]);
    issuer.push_token(200, token_body("access-new", "refresh-new", 3600));
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    connected(&service, "user-a").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(service.disconnect("user-a").await.unwrap().is_none());
    let error = service
        .for_user("user-a".into())
        .credential()
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(error.to_string().contains("Connect Grok locally"));
    assert!(!service.status("user-a").await.unwrap().connected);
}

#[tokio::test]
async fn disconnect_during_refresh_leaves_the_account_removed() {
    let issuer = Issuer::new();
    issuer.set_tokens(vec![(200, token_body("access-old", "refresh-old", 1))]);
    issuer.push_token(200, token_body("access-new", "refresh-new", 3600));
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    connected(&service, "user-a").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    issuer.hold_next_refresh().await;
    let refresh_started = issuer.refresh_started.notified();
    let credentials = service.for_user("user-a".into());
    let refresh = tokio::spawn(async move { credentials.credential().await.map(|_| ()) });
    refresh_started.await;
    let disconnect = {
        let service = service.clone();
        tokio::spawn(async move { service.disconnect("user-a").await })
    };
    issuer.release_refresh().await;
    let _ = refresh.await.unwrap();
    disconnect.await.unwrap().unwrap();
    assert!(!service.status("user-a").await.unwrap().connected);
    let reloaded = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    assert!(!reloaded.status("user-a").await.unwrap().connected);
}

#[tokio::test]
async fn disconnect_revokes_the_refresh_token() {
    let issuer = Issuer::new();
    let (url, _server) = serve(issuer.clone()).await;
    let directory = tempfile::tempdir().unwrap();
    let service = GrokService::load_with_issuer(directory.path(), &url).unwrap();
    service.start_login("user-a").await.unwrap();
    connected(&service, "user-a").await;
    assert!(service.disconnect("user-a").await.unwrap().is_none());
    assert!(!service.status("user-a").await.unwrap().connected);
    assert!(
        issuer
            .requests()
            .iter()
            .any(|request| request.starts_with("POST /oauth2/revoke")
                && request.contains("refresh-1"))
    );
}

#[test]
fn jwt_claims_are_read_from_the_payload() {
    let payload = Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        br#"{"email":"a@x.ai","sub":"user-1","exp":1700000000}"#,
    );
    let token = format!("header.{payload}.sig");
    assert_eq!(jwt_claim(&token, "email").as_deref(), Some("a@x.ai"));
    assert_eq!(jwt_claim(&token, "sub").as_deref(), Some("user-1"));
    assert_eq!(jwt_claim(&token, "exp").as_deref(), Some("1700000000"));
}
