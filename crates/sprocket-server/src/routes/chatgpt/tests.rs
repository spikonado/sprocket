use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use tower::ServiceExt;

use super::*;

async fn fixture() -> (tempfile::TempDir, AppState, String) {
    let directory = tempfile::tempdir().unwrap();
    let auth = crate::auth::AuthState::load(directory.path()).unwrap();
    let (_, session) = auth.bootstrap_browser_session(true).await.unwrap();
    auth.bind_session_user(&session, "user-a").await.unwrap();
    let native_auth = sprocket_host::native_auth::NativeAuthManager::new(
        "https://example.convex.cloud".into(),
        "http://127.0.0.1:7731/auth/callback".into(),
        directory.path(),
        Some(Arc::clone(&auth) as Arc<dyn sprocket_host::native_auth::BrowserSessions>),
    );
    let state = AppState::for_test(
        auth,
        native_auth,
        directory.path().to_owned(),
        true,
        sprocket_host::package_update::PackageUpdateManager::disabled(),
    );
    (directory, state, session)
}

fn request(path: &str, session: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(path)
        .header(header::HOST, "127.0.0.1:7731")
        .header(header::ORIGIN, "http://127.0.0.1:7731")
        .header(
            header::COOKIE,
            format!("{}={session}", crate::SESSION_COOKIE_NAME),
        )
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn local_status_is_account_scoped_and_reports_login_availability() {
    let (_directory, state, session) = fixture().await;
    let app = crate::test_support::test_router(state);
    let response = app
        .clone()
        .oneshot(request(
            "/api/chatgpt/status",
            &session,
            serde_json::json!({"userId":"user-a"}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 65536)
        .await
        .unwrap();
    let status: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        status,
        serde_json::json!({
            "accounts":[], "loginAvailable":true
        })
    );
    let response = app
        .oneshot(request(
            "/api/chatgpt/status",
            &session,
            serde_json::json!({"userId":"user-b"}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn reorder_requires_the_bound_user_and_a_csrf_safe_request() {
    let (_directory, state, session) = fixture().await;
    let app = crate::test_support::test_router(state);
    let response = app
        .clone()
        .oneshot(request(
            "/api/chatgpt/reorder",
            &session,
            serde_json::json!({"userId":"user-b", "connectionIds":[]}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let mut unsafe_request = request(
        "/api/chatgpt/reorder",
        &session,
        serde_json::json!({"userId":"user-a", "connectionIds":[]}),
    );
    unsafe_request
        .headers_mut()
        .insert(header::ORIGIN, "https://example.com".parse().unwrap());
    let response = app.oneshot(unsafe_request).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn unknown_browser_sign_in_reports_an_error_the_client_can_stop_on() {
    let (_directory, state, session) = fixture().await;
    let response = crate::test_support::test_router(state)
        .oneshot(request(
            "/api/chatgpt/browser/result",
            &session,
            serde_json::json!({"userId":"user-a", "state":"expired"}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 65536)
        .await
        .unwrap();
    let result: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(result["status"], "error");
}
