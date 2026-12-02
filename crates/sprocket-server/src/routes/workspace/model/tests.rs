use std::path::Path;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use tower::ServiceExt;

use super::super::routes;
use crate::AppState;

async fn model_test_app(data_dir: &Path) -> (axum::Router, String) {
    let auth = crate::auth::AuthState::load(data_dir).unwrap();
    let (_, token) = auth.bootstrap_browser_session(true).await.unwrap();
    auth.bind_session_user(&token, "test-user").await.unwrap();
    let native_auth = sprocket_host::native_auth::NativeAuthManager::configured_for_test(
        sprocket_host::native_auth::NativeAuthConfig {
            workos_client_id: "client_test".to_string(),
        },
        crate::auth::desktop_login_callback_url(7731),
    );
    let state = AppState::for_test(
        auth,
        native_auth,
        data_dir.to_path_buf(),
        true,
        sprocket_host::package_update::PackageUpdateManager::disabled(),
    );
    (routes().with_state(state), token)
}

fn model_request(workspace: Option<&Path>, path: &str, token: Option<&str>) -> Request<Body> {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if let Some(workspace) = workspace {
        query.append_pair("workspacePath", &workspace.to_string_lossy());
    }
    let query = query.append_pair("path", path).finish();
    let uri = format!("/workspace/model?{query}");
    let mut builder = Request::builder().method("GET").uri(uri);
    if let Some(token) = token {
        builder = builder.header(
            "cookie",
            format!("{}={token}", crate::config::SESSION_COOKIE_NAME),
        );
    }
    builder.body(Body::empty()).unwrap()
}

#[tokio::test]
async fn local_model_serves_supported_formats_and_enforces_auth() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let stl = b"solid box\nendsolid box\n";
    let step = b"ISO-10303-21;\nEND-ISO-10303-21;\n";
    std::fs::create_dir(workspace.path().join("cad")).unwrap();
    std::fs::write(workspace.path().join("cad/part.stl"), stl).unwrap();
    std::fs::write(workspace.path().join("cad/housing.STEP"), step).unwrap();
    let (app, token) = model_test_app(data.path()).await;

    let denied = app
        .clone()
        .oneshot(model_request(Some(workspace.path()), "cad/part.stl", None))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    let response = app
        .clone()
        .oneshot(model_request(
            Some(workspace.path()),
            "cad/part.stl",
            Some(&token),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "model/stl");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        response.headers()[header::X_CONTENT_TYPE_OPTIONS],
        "nosniff"
    );
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    assert_eq!(body.as_ref(), stl);

    let absolute = workspace.path().join("cad/housing.STEP");
    let response = app
        .oneshot(model_request(
            None,
            &absolute.to_string_lossy(),
            Some(&token),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "model/step");
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    assert_eq!(body.as_ref(), step);
}

#[tokio::test]
async fn local_model_rejects_unsupported_and_nonregular_files() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("secret.txt"), b"nope").unwrap();
    std::fs::create_dir(workspace.path().join("dir.stl")).unwrap();
    let (app, token) = model_test_app(data.path()).await;

    for path in ["secret.txt", "dir.stl"] {
        let response = app
            .clone()
            .oneshot(model_request(Some(workspace.path()), path, Some(&token)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
}
