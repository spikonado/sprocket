use super::super::convert::{
    MAX_MODEL_IMAGE_BYTES, ParseFilePersistedOutput, decode_image_info, fit_image_for_model,
    flatten_onto_white, replay_tool_output,
};
use super::*;
use base64::Engine;
use rig::message::{DocumentSourceKind, ImageMediaType, ToolResultContent};
use std::io::Cursor;

// codespell:ignore pard
fn args(path: impl Into<String>) -> ParseFileArgs {
    ParseFileArgs { path: path.into() }
}

fn temp_dir(label: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "sprocket-parse-file-{label}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&path).expect("temp dir");
    path
}

fn png_of_size(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
        width,
        height,
        image::Rgb([0, 0, 255]),
    ))
    .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
    .expect("encode png");
    bytes
}

async fn replayed_image_bytes(value: &serde_json::Value) -> Vec<u8> {
    let output = replay_tool_output(value).await.expect("replay");
    let [ToolResultContent::Image(image)] = output.as_content() else {
        panic!("expected only an image block");
    };
    let DocumentSourceKind::Base64(data) = &image.data else {
        panic!("expected a base64 image");
    };
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .expect("base64")
}

async fn persist(
    workspace: &Path,
    cache: &Path,
    path: &str,
) -> anyhow::Result<ParseFilePersistedOutput> {
    persist_with_images(workspace, cache, true, path).await
}

async fn persist_with_images(
    workspace: &Path,
    cache: &Path,
    supports_images: bool,
    path: &str,
) -> anyhow::Result<ParseFilePersistedOutput> {
    persist_parse_file(
        workspace,
        cache,
        WorkspaceCancellation::new(),
        supports_images,
        args(path),
        None,
    )
    .await
}

#[tokio::test]
async fn oversized_images_are_downscaled_when_persisted_and_when_replayed_from_old_caches() {
    let workspace = temp_dir("downscale");
    let cache = temp_dir("downscale-cache");
    let large = png_of_size(3000, 1500);
    tokio::fs::write(workspace.join("large.png"), &large)
        .await
        .expect("write");

    let persisted = persist(&workspace, &cache, "large.png")
        .await
        .expect("persist");
    let ParseFilePersistedOutput::Image { width, height, .. } = &persisted else {
        panic!("expected image output, got {persisted:?}");
    };
    assert_eq!((*width, *height), (2000, 1000));
    let value = serde_json::to_value(&persisted).expect("value");
    let replayed = replayed_image_bytes(&value).await;
    assert_eq!(
        decode_image_info(&replayed).expect("decode"),
        (ImageMediaType::PNG, 2000, 1000)
    );

    let legacy_path = cache.join("legacy.png");
    tokio::fs::write(&legacy_path, &large)
        .await
        .expect("write legacy");
    let legacy = serde_json::json!({
        "outputType": "image",
        "mediaType": "image/png",
        "path": legacy_path,
        "source": { "type": "path", "path": "large.png" },
        "byteSize": large.len(),
        "width": 3000,
        "height": 1500
    });
    let replayed = replayed_image_bytes(&legacy).await;
    assert_eq!(
        decode_image_info(&replayed).expect("decode"),
        (ImageMediaType::PNG, 2000, 1000)
    );

    let _ = tokio::fs::remove_dir_all(workspace).await;
    let _ = tokio::fs::remove_dir_all(cache).await;
}

#[test]
fn images_too_heavy_as_png_are_re_encoded_as_jpeg() {
    let mut state = 0x2545_f491_u32;
    let noise = image::RgbImage::from_fn(1500, 1500, |_, _| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        let [r, g, b, _] = state.to_le_bytes();
        image::Rgb([r, g, b])
    });
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(noise)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .expect("encode png");
    assert!(png.len() > MAX_MODEL_IMAGE_BYTES);

    let fitted = fit_image_for_model(png).expect("fit");
    assert_eq!(fitted.media_type, ImageMediaType::JPEG);
    assert_eq!(fitted.width, fitted.height);
    assert!(fitted.bytes.len() <= MAX_MODEL_IMAGE_BYTES);
}

#[test]
fn transparent_pixels_flatten_to_white_for_jpeg() {
    let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_fn(2, 1, |x, _| {
        if x == 0 {
            image::Rgba([0, 0, 0, 0])
        } else {
            image::Rgba([0, 0, 0, 255])
        }
    }));
    let flat = flatten_onto_white(&image);
    assert_eq!(flat.get_pixel(0, 0).0, [255, 255, 255]);
    assert_eq!(flat.get_pixel(1, 0).0, [0, 0, 0]);
}
