use std::path::Path;

use axum::body::to_bytes;
use axum::http::{StatusCode, header};
use tower::ServiceExt;

use super::super::test_support::{local_file_app, local_file_request};
use super::*;

#[tokio::test]
async fn local_image_serves_relative_and_absolute_images_without_an_attachment() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let image = b"\x89PNG\r\n\x1a\npng-data";
    std::fs::create_dir(workspace.path().join("images")).unwrap();
    std::fs::write(workspace.path().join("images/photo.bin"), image).unwrap();
    std::fs::write(
        workspace.path().join("images/vector.svg"),
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    )
    .unwrap();
    let (app, token) = local_file_app(data.path()).await;

    let denied = app
        .clone()
        .oneshot(local_file_request(
            "image",
            Some(workspace.path()),
            "images/photo.bin",
            None,
        ))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    let mut paths = vec![
        "images/photo.bin".to_string(),
        workspace
            .path()
            .join("images/photo.bin")
            .to_string_lossy()
            .into_owned(),
    ];
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            workspace.path().join("images/photo.bin"),
            workspace.path().join("images/internal-link.png"),
        )
        .unwrap();
        paths.push("images/internal-link.png".to_string());
    }
    for path in paths {
        let response = app
            .clone()
            .oneshot(local_file_request(
                "image",
                Some(workspace.path()),
                &path,
                Some(&token),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
        let contents = to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(contents.as_ref(), &image[..]);
    }

    let svg = app
        .oneshot(local_file_request(
            "image",
            Some(workspace.path()),
            "images/vector.svg",
            Some(&token),
        ))
        .await
        .unwrap();
    assert_eq!(svg.status(), StatusCode::OK);
    assert_eq!(svg.headers()[header::CONTENT_TYPE], "image/svg+xml");
    assert_eq!(
        svg.headers().get("content-security-policy").unwrap(),
        "sandbox; default-src 'none'"
    );
}

#[tokio::test]
async fn local_image_serves_images_outside_the_workspace() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("outside.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    let (app, token) = local_file_app(data.path()).await;

    let traversal_path = Path::new("..")
        .join(outside.path().file_name().unwrap())
        .join("outside.png");
    for (base, path) in [
        (Some(workspace.path()), traversal_path),
        (None, outside.path().join("outside.png")),
    ] {
        let response = app
            .clone()
            .oneshot(local_file_request(
                "image",
                base,
                &path.to_string_lossy(),
                Some(&token),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
        let contents = to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(contents.as_ref(), b"\x89PNG\r\n\x1a\n");
    }

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            outside.path().join("outside.png"),
            workspace.path().join("linked.png"),
        )
        .unwrap();
        let linked_image = app
            .oneshot(local_file_request(
                "image",
                Some(workspace.path()),
                "linked.png",
                Some(&token),
            ))
            .await
            .unwrap();
        assert_eq!(linked_image.status(), StatusCode::OK);
    }
}

#[tokio::test]
async fn local_image_rejects_unsupported_oversized_or_nonregular_files() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("fake.png"), b"not an image").unwrap();
    std::fs::File::create(workspace.path().join("oversized.png"))
        .unwrap()
        .set_len(MAX_LOCAL_IMAGE_BYTES + 1)
        .unwrap();
    std::fs::create_dir(workspace.path().join("directory.png")).unwrap();
    let (app, token) = local_file_app(data.path()).await;

    for path in ["fake.png", "oversized.png", "directory.png"] {
        let response = app
            .clone()
            .oneshot(local_file_request(
                "image",
                Some(workspace.path()),
                path,
                Some(&token),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
}

#[test]
fn image_sniffing_recognizes_supported_formats_and_sandboxes_svg() {
    let avif = [
        0, 0, 0, 16, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f', 0, 0, 0, 0,
    ];
    for (contents, expected_type) in [
        (&b"\x89PNG\r\n\x1a\n"[..], "image/png"),
        (&b"\xff\xd8\xff\x00"[..], "image/jpeg"),
        (&b"GIF89a"[..], "image/gif"),
        (&b"RIFF\x04\x00\x00\x00WEBP"[..], "image/webp"),
        (&b"BM"[..], "image/bmp"),
        (&avif[..], "image/avif"),
        (
            &b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>"[..],
            "image/svg+xml",
        ),
        (
            &b"<?xml version=\"1.0\"?><!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd\"><svg/>"[..],
            "image/svg+xml",
        ),
        (
            &b"<!DOCTYPE svg [<!ENTITY label \"Board > layout\">]><svg/>"[..],
            "image/svg+xml",
        ),
    ] {
        assert_eq!(detect_image_media_type(contents), Some(expected_type));
    }
    assert_eq!(detect_image_media_type(b"plain text"), None);
}
