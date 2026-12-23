use std::path::Path;

use axum::body::Body;
use axum::http::Request;

use super::routes;
use crate::AppState;

pub(super) async fn local_file_app(data_dir: &Path) -> (axum::Router, String) {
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

pub(super) fn local_file_request(
    route: &str,
    workspace: Option<&Path>,
    path: &str,
    token: Option<&str>,
) -> Request<Body> {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if let Some(workspace) = workspace {
        query.append_pair("workspacePath", &workspace.to_string_lossy());
    }
    let query = query.append_pair("path", path).finish();
    let mut builder = Request::builder().uri(format!("/workspace/{route}?{query}"));
    if let Some(token) = token {
        builder = builder.header(
            "cookie",
            format!("{}={token}", crate::config::SESSION_COOKIE_NAME),
        );
    }
    builder.body(Body::empty()).unwrap()
}
