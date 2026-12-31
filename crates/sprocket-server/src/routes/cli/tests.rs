use super::*;
use axum::body::Body;
use axum::http::Request;
use tower::ServiceExt;

#[tokio::test]
async fn authenticated_cli_compatibility_errors_explain_how_to_reconnect() {
    let (_directory, state, _, _) = fixture().await;
    for (version, deployment, guidance) in [
        ("999.0.0", state.host.convex.deployment_url(), "Restart"),
        (
            sprocket_workspace::SPROCKET_VERSION,
            "https://other.convex.cloud",
            "PUBLIC_CONVEX_URL",
        ),
    ] {
        let mut request = CliBootstrapRequest {
            client: CliConnectRequest {
                client_id: uuid::Uuid::new_v4().to_string(),
                client_version: version.into(),
                deployment_url: deployment.into(),
            },
            session_token: uuid::Uuid::new_v4().to_string(),
            proof: Vec::new(),
        };
        let (status, _) = call(&state, "", "bootstrap", &request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        request.proof = state
            .auth
            .pairing_proof(&cli_bootstrap_message(
                &state.auth.instance_id,
                &state.http_base_url,
                &request,
            ))
            .unwrap();
        let bootstrap = call(&state, "", "bootstrap", &request).await;
        assert_eq!(bootstrap.0, StatusCode::CONFLICT);
        let error = bootstrap.1["error"].as_str().unwrap();
        assert!(error.contains(guidance), "{error}");
        if version == "999.0.0" {
            assert!(error.contains(version), "{error}");
            assert!(
                error.contains(sprocket_workspace::SPROCKET_VERSION),
                "{error}"
            );
        }
        assert!(
            !state
                .auth
                .session_state(Some(&request.session_token))
                .await
                .authenticated
        );
        assert!(
            state
                .cli_sessions
                .client(&request.client.client_id, &request.session_token)
                .is_err()
        );
    }
}

async fn fixture() -> (tempfile::TempDir, AppState, String, CliRunRequest) {
    let directory = tempfile::tempdir().unwrap();
    let auth = crate::auth::AuthState::load(directory.path()).unwrap();
    let token = uuid::Uuid::new_v4().to_string();
    let native_auth = sprocket_host::native_auth::NativeAuthManager::configured_for_test(
        sprocket_host::native_auth::NativeAuthConfig {
            workos_client_id: "client_test".into(),
        },
        "http://127.0.0.1/callback".into(),
    );
    let state = AppState::for_test(
        auth,
        native_auth,
        directory.path().to_owned(),
        true,
        sprocket_host::package_update::PackageUpdateManager::disabled(),
    );
    let request = CliRunRequest {
        client_id: uuid::Uuid::new_v4().to_string(),
        prompt: "task".into(),
        directory: directory.path().display().to_string(),
        thread_id: None,
        model: None,
        reasoning: None,
        service_tier: None,
    };
    state
        .cli_sessions
        .connect(&request.client_id, &token)
        .await
        .unwrap();
    (directory, state, token, request)
}

async fn call(
    state: &AppState,
    token: &str,
    operation: &str,
    body: &impl serde::Serialize,
) -> (StatusCode, serde_json::Value) {
    let response = crate::test_support::test_router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/cli/{operation}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(body).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn cli_control_requires_the_owning_session() {
    let (_directory, state, _, request) = fixture().await;
    let client_request = CliClientRequest {
        client_id: request.client_id.clone(),
    };
    let (_, other_token) = state.auth.bootstrap_browser_session(true).await.unwrap();
    assert_eq!(
        call(&state, &other_token, "cancel", &client_request)
            .await
            .0,
        StatusCode::CONFLICT
    );
}
