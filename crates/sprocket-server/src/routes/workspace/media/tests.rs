use axum::body::to_bytes;
use axum::http::{HeaderValue, StatusCode, header};
use tower::ServiceExt;

use super::super::test_support::{local_file_app, local_file_request};

#[tokio::test]
async fn local_media_serves_byte_ranges_to_signed_in_browsers() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("demo.mp4"), b"0123456789").unwrap();
    let (app, token) = local_file_app(data.path()).await;
    let request = |token| local_file_request("media", Some(workspace.path()), "demo.mp4", token);

    let denied = app.clone().oneshot(request(None)).await.unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    let mut seek = request(Some(&token));
    seek.headers_mut()
        .insert(header::RANGE, HeaderValue::from_static("bytes=4-6"));
    let response = app.oneshot(seek).await.unwrap();
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "video/mp4");
    assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 4-6/10");
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    assert_eq!(body.as_ref(), b"456");
}

#[tokio::test]
async fn local_media_rejects_other_files() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("secret.txt"), b"nope").unwrap();
    std::fs::create_dir(workspace.path().join("directory.mp4")).unwrap();
    let (app, token) = local_file_app(data.path()).await;

    for path in ["secret.txt", "directory.mp4", "missing.mp4"] {
        let request = local_file_request("media", Some(workspace.path()), path, Some(&token));
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
}
