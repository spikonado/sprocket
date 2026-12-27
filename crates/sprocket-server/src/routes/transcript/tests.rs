use serde::de::DeserializeOwned;
use serde_json::json;

use super::*;

fn parse<T: DeserializeOwned>(thread_id: &str, mut extra: serde_json::Value) -> bool {
    extra["userId"] = "user-1".into();
    extra["threadId"] = thread_id.into();
    serde_json::from_value::<T>(extra).is_ok()
}

#[test]
fn request_thread_ids_reject_unsafe_paths() {
    for thread_id in [
        "", "blobs", "BLOBS", "../other", "a\\b", "C:", "blobs ", "thread-1",
    ] {
        let valid = thread_id == "thread-1";
        assert_eq!(parse::<TranscriptRowsScope>(thread_id, json!({})), valid);
        assert_eq!(
            parse::<TranscriptRowScope>(thread_id, json!({"rowId":"text:run:source:0"})),
            valid
        );
        assert_eq!(
            parse::<TranscriptAttachmentRequest>(thread_id, json!({"fileId":"file-1"})),
            valid
        );
    }
}

#[tokio::test]
async fn attachments_report_only_their_stored_type() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("voice.bin");
    std::fs::write(&path, b"0123456789").unwrap();

    let response = attachment_response(&path, "audio/mp4", Request::default()).await;

    let types: Vec<_> = response
        .headers()
        .get_all(header::CONTENT_TYPE)
        .iter()
        .collect();
    assert_eq!(types, ["audio/mp4"]);
}

#[tokio::test]
async fn only_pdf_attachments_open_in_the_browser() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("file.bin");
    std::fs::write(&path, b"0123456789").unwrap();

    for (media_type, disposition) in [("application/pdf", "inline"), ("text/html", "attachment")] {
        let response = attachment_response(&path, media_type, Request::default()).await;
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            disposition,
            "{media_type}"
        );
    }
}

#[test]
fn row_ids_are_opaque_and_page_numbers_use_the_part_number_range() {
    assert!(parse::<TranscriptRowScope>(
        "thread-1",
        json!({"rowId":"text:run:source/with.dots:0"})
    ));
    assert!(parse::<TranscriptRowsScope>(
        "thread-1",
        json!({"before": 200})
    ));
    for before in [json!(-1), json!(1.5), json!(u64::MAX)] {
        assert!(!parse::<TranscriptRowsScope>(
            "thread-1",
            json!({"before":before})
        ));
    }
    for row_id in ["".into(), "row\n1".into(), "x".repeat(513)] {
        assert!(!parse::<TranscriptRowScope>(
            "thread-1",
            json!({"rowId":row_id})
        ));
    }
}
