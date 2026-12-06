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
        Some(std::sync::Arc::clone(&auth)
            as std::sync::Arc<
                dyn sprocket_host::native_auth::BrowserSessions,
            >),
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

fn request(
    method: &str,
    path: &str,
    session: &str,
    body: Option<serde_json::Value>,
) -> Request<Body> {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:7731")
        .header(header::ORIGIN, "http://127.0.0.1:7731")
        .header(
            header::COOKIE,
            format!("{}={session}", crate::SESSION_COOKIE_NAME),
        );
    if body.is_some() {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
    }
    builder
        .body(Body::from(
            body.map(|value| value.to_string()).unwrap_or_default(),
        ))
        .unwrap()
}

#[tokio::test]
async fn local_status_is_account_scoped_and_reports_login_availability() {
    let (_directory, state, session) = fixture().await;
    let app = crate::test_support::test_router(state);
    let response = app
        .clone()
        .oneshot(request("GET", "/api/grok?userId=user-a", &session, None))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 65536)
        .await
        .unwrap();
    let status: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(status["connected"], false);
    assert_eq!(status["loginAvailable"], true);
    assert_eq!(status["account"], serde_json::Value::Null);
    let response = app
        .oneshot(request("GET", "/api/grok?userId=user-b", &session, None))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn cancel_login_is_account_scoped() {
    let (_directory, state, session) = fixture().await;
    let response = crate::test_support::test_router(state)
        .oneshot(request(
            "POST",
            "/api/grok/login/cancel",
            &session,
            Some(serde_json::json!({"userId":"user-b", "loginId":"login-1"})),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}
