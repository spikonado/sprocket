use axum::body::to_bytes;
use axum::http::{StatusCode, header};
use tower::ServiceExt;

use super::super::test_support::{local_file_app, local_file_request};

#[tokio::test]
async fn local_model_serves_supported_formats_and_enforces_auth() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let stl = b"solid box\nendsolid box\n";
    let step = b"ISO-10303-21;\nEND-ISO-10303-21;\n";
    std::fs::create_dir(workspace.path().join("cad")).unwrap();
    std::fs::write(workspace.path().join("cad/part.stl"), stl).unwrap();
    std::fs::write(workspace.path().join("cad/housing.STEP"), step).unwrap();
    let (app, token) = local_file_app(data.path()).await;

    let denied = app
        .clone()
        .oneshot(local_file_request(
            "model",
            Some(workspace.path()),
            "cad/part.stl",
            None,
        ))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    let response = app
        .clone()
        .oneshot(local_file_request(
            "model",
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
        .oneshot(local_file_request(
            "model",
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
    let (app, token) = local_file_app(data.path()).await;

    for path in ["secret.txt", "dir.stl"] {
        let response = app
            .clone()
            .oneshot(local_file_request(
                "model",
                Some(workspace.path()),
                path,
                Some(&token),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
}
