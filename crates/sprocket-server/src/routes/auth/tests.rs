use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, header};
use tower::ServiceExt;
use uuid::Uuid;

use super::*;
use crate::auth;

async fn test_state(loopback_supported: bool) -> (AppState, String, String) {
    let temp_dir =
        std::env::temp_dir().join(format!("sprocket-auth-route-test-{}", Uuid::new_v4()));
    let auth = auth::AuthState::load(&temp_dir).expect("auth state");
    let credential = auth.pairing_credential().to_string();
    let (_, session_token) = auth
        .bootstrap_browser_session(true)
        .await
        .expect("bootstrap");
    let native_auth = sprocket_host::native_auth::NativeAuthManager::configured_for_test(
        sprocket_host::native_auth::NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        auth::desktop_login_callback_url(7731),
    );
    let state = AppState::for_test(
        auth,
        native_auth,
        temp_dir,
        loopback_supported,
        sprocket_host::package_update::PackageUpdateManager::disabled(),
    );
    (state, session_token, credential)
}

fn router(state: AppState) -> axum::Router {
    crate::test_support::test_router(state).layer(axum::middleware::from_fn(
        |mut request: Request<Body>, next: axum::middleware::Next| async move {
            if !request.headers().contains_key(header::HOST) {
                request
                    .headers_mut()
                    .insert(header::HOST, "127.0.0.1:7731".parse().unwrap());
            }
            if !request.headers().contains_key(header::ORIGIN) {
                request
                    .headers_mut()
                    .insert(header::ORIGIN, "http://127.0.0.1:7731".parse().unwrap());
            }
            next.run(request).await
        },
    ))
}

async fn read_json(response: axum::http::Response<Body>) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

async fn read_text(response: axum::http::Response<Body>) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    String::from_utf8(bytes.to_vec()).expect("utf8")
}

fn session_cookie(session_token: &str) -> String {
    format!("{}={session_token}", crate::SESSION_COOKIE_NAME)
}

fn with_peer(mut request: Request<Body>, peer: &str) -> Request<Body> {
    request
        .extensions_mut()
        .insert(ConnectInfo(peer.parse::<SocketAddr>().unwrap()));
    request
}

fn native_token_request(session_token: Option<&str>, origin: &str) -> Request<Body> {
    let mut request = Request::builder()
        .method("POST")
        .uri("/api/auth/native-session/token")
        .header(header::HOST, "127.0.0.1:7731")
        .header(header::ORIGIN, origin)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(session_token) = session_token {
        request = request.header(header::COOKIE, session_cookie(session_token));
    }
    request
        .body(Body::from(r#"{"forceRefreshToken":false}"#))
        .unwrap()
}

#[tokio::test]
async fn login_error_preserves_credential_store_causes_and_escapes_html() {
    let error = anyhow::Error::new(keyring::Error::NoStorageAccess(
        std::io::Error::other("keyring <login> is locked & cannot be unlocked").into(),
    ))
    .context("failed to persist WorkOS refresh token");

    let response = desktop_login_error_response(StatusCode::BAD_REQUEST, &error);
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let html = read_text(response).await;
    assert!(html.contains("failed to persist WorkOS refresh token"));
    assert!(html.contains("keyring &lt;login&gt; is locked &amp; cannot be unlocked"));
    assert!(!html.contains("<login>"));
}

#[tokio::test]
async fn login_error_does_not_disclose_credential_bytes() {
    let secret = "private-refresh-token";
    let error = anyhow::Error::new(keyring::Error::BadEncoding(secret.as_bytes().to_vec()))
        .context("failed to load WorkOS refresh token");

    let response = desktop_login_error_response(StatusCode::BAD_REQUEST, &error);
    let html = read_text(response).await;
    assert!(html.contains("failed to load WorkOS refresh token"));
    assert!(html.contains("Password data is not valid UTF-8"));
    assert!(!html.contains(secret));
    assert!(!html.contains(&format!("{:?}", secret.as_bytes())));
}

#[tokio::test]
async fn login_error_keeps_provider_causes_private() {
    let error = anyhow::Error::new(workos::Error::Builder(
        "private-authorization-code".to_string(),
    ))
    .context("WorkOS authorization-code exchange failed");

    let response = desktop_login_error_response(StatusCode::BAD_REQUEST, &error);
    let html = read_text(response).await;
    assert!(html.contains("WorkOS authorization-code exchange failed"));
    assert!(!html.contains("private-authorization-code"));
}

#[tokio::test]
async fn native_token_rejects_cross_origin() {
    let (state, session_token, _) = test_state(true).await;
    let app = router(state);
    for origin in [
        "https://attacker.example",
        "http://127.0.0.1:8080",
        "null",
        "http://127.0.0.1:7731/",
    ] {
        let response = app
            .clone()
            .oneshot(native_token_request(Some(&session_token), origin))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{origin}");
    }
}

#[tokio::test]
async fn only_loopback_peers_reach_authenticated_routes() {
    let (state, session_token, _) = test_state(true).await;
    let app = router(state);
    let mut request = native_token_request(Some(&session_token), "http://127.0.0.1:7731");
    request
        .headers_mut()
        .insert("x-forwarded-for", "127.0.0.1".parse().unwrap());
    let response = app
        .clone()
        .oneshot(with_peer(request, "192.168.1.50:54321"))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let mapped_loopback = app
        .oneshot(with_peer(
            native_token_request(Some(&session_token), "http://127.0.0.1:7731"),
            "[::ffff:127.0.0.1]:54321",
        ))
        .await
        .unwrap();
    assert_eq!(mapped_loopback.status(), StatusCode::OK);
}

#[tokio::test]
async fn native_token_requires_a_sign_in_on_the_session_and_rejects_another_account() {
    let (state, session_token, _) = test_state(true).await;
    let auth = Arc::clone(&state.auth);
    let native_auth = Arc::clone(&state.host.native_auth);
    native_auth.authenticate_for_test("user-a").await;
    let app = router(state);
    let unbound = app
        .clone()
        .oneshot(native_token_request(
            Some(&session_token),
            "http://127.0.0.1:7731",
        ))
        .await
        .unwrap();
    assert_eq!(unbound.status(), StatusCode::OK);
    assert_eq!(read_json(unbound).await, serde_json::Value::Null);
    assert!(!auth.session_has_user(&session_token).await);

    auth.bind_session_user(&session_token, "user-a")
        .await
        .unwrap();
    let response = app
        .clone()
        .oneshot(native_token_request(
            Some(&session_token),
            "http://127.0.0.1:7731",
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let payload = read_json(response).await;
    assert_eq!(payload["accessToken"], "test-access-token");
    assert_eq!(payload["user"]["id"], "user-a");
    assert!(payload.get("refreshToken").is_none());

    native_auth.authenticate_for_test("user-b").await;
    let response = app
        .oneshot(native_token_request(
            Some(&session_token),
            "http://127.0.0.1:7731",
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert!(read_json(response).await.get("accessToken").is_none());
    auth.require_session_user(&session_token, "user-a")
        .await
        .unwrap();
}

#[tokio::test]
async fn remote_native_token_is_empty_until_bound_to_the_matching_owner() {
    let (state, _, _) = test_state(true).await;
    state.host.native_auth.authenticate_for_test("user-a").await;
    let (_, remote_session) = state
        .auth
        .bootstrap_browser_session(false)
        .await
        .expect("remote session");
    let (_, foreign_session) = state
        .auth
        .bootstrap_browser_session(false)
        .await
        .expect("remote session");
    let auth = Arc::clone(&state.auth);
    let app = router(state);
    let request = |session_token: &str| {
        Request::builder()
            .method("POST")
            .uri("/api/auth/native-session/token")
            .header(header::HOST, "machine.tailnet.ts.net")
            .header(header::ORIGIN, "https://machine.tailnet.ts.net")
            .header(header::COOKIE, session_cookie(session_token))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"forceRefreshToken":false}"#))
            .unwrap()
    };

    let unbound = app.clone().oneshot(request(&remote_session)).await.unwrap();
    assert_eq!(unbound.status(), StatusCode::OK);
    assert_eq!(read_json(unbound).await, serde_json::Value::Null);

    auth.bind_session_user(&remote_session, "user-a")
        .await
        .unwrap();
    let accepted = app.clone().oneshot(request(&remote_session)).await.unwrap();
    assert_eq!(accepted.status(), StatusCode::OK);
    assert_eq!(
        read_json(accepted).await["accessToken"],
        "test-access-token"
    );

    auth.bind_session_user(&foreign_session, "user-b")
        .await
        .unwrap();
    let mismatched = app.oneshot(request(&foreign_session)).await.unwrap();
    assert_eq!(mismatched.status(), StatusCode::UNAUTHORIZED);
}

#[test]
fn browser_connection_rejects_missing_headers_and_foreign_http_origins() {
    let mut headers = HeaderMap::new();
    assert_eq!(browser_connection(&headers), None);
    headers.insert(header::HOST, "localhost:5173".parse().unwrap());
    assert_eq!(browser_connection(&headers), None);
    headers.insert(header::ORIGIN, "http://localhost:5173".parse().unwrap());
    assert_eq!(
        browser_connection(&headers),
        Some(BrowserConnection::Loopback)
    );
    headers.insert(header::HOST, "[::1]:17731".parse().unwrap());
    headers.insert(header::ORIGIN, "http://[::1]:17731".parse().unwrap());
    assert_eq!(
        browser_connection(&headers),
        Some(BrowserConnection::Loopback)
    );
    headers.insert(header::HOST, "attacker.example:7731".parse().unwrap());
    headers.insert(
        header::ORIGIN,
        "http://attacker.example:7731".parse().unwrap(),
    );
    assert_eq!(browser_connection(&headers), None);
    headers.insert(
        header::ORIGIN,
        "https://attacker.example:7731".parse().unwrap(),
    );
    assert_eq!(browser_connection(&headers), Some(BrowserConnection::Https));
}
