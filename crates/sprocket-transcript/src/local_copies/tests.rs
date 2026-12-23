use std::fs::File;
use std::future::ready;
use std::time::{Duration, SystemTime};

use serde_json::json;

use super::*;
use crate::retention::LAST_OPENED_FILE;

fn part(number: u32) -> TranscriptPart {
    serde_json::from_value(json!({
        "number": number,
        "sourceKey": format!("prompt:{number}"),
        "kind": "prompt",
        "runId": "run",
        "prompt": { "text": format!("part {number}"), "imageUploads": [] }
    }))
    .unwrap()
}

fn status(thread: &str, value: serde_json::Value) -> CloudStatus {
    let mut value = value;
    value["threadId"] = thread.into();
    let status: LocalCopyStatus = serde_json::from_value(value).unwrap();
    assert_eq!(status.thread_id, thread);
    status.status
}

fn present(thread: &str, parent: Option<&str>, total: u32) -> CloudStatus {
    status(
        thread,
        json!({
            "status": "present",
            "title": thread,
            "repositoryKey": "github.com/o/r",
            "parentThreadId": parent,
            "lastMessageAt": 1_700_000_000_000.0,
            "totalParts": f64::from(total),
        }),
    )
}

async fn reconcile(store: &TranscriptStore, thread: &str, status: CloudStatus) {
    store
        .reconcile_local_copy(
            "user",
            thread,
            status,
            |from, to| ready(Ok((from..to).rev().map(part).collect())),
            |_| ready(Ok(None)),
        )
        .await
        .unwrap();
}

fn opened_at(store: &TranscriptStore, thread: &str) -> SystemTime {
    fs::metadata(store.thread_dir("user", thread).join(LAST_OPENED_FILE))
        .unwrap()
        .modified()
        .unwrap()
}

#[tokio::test]
async fn applies_cloud_status_to_cached_threads() {
    let root = tempfile::tempdir().unwrap();
    let store = TranscriptStore::new(root.path().to_owned());
    for thread in ["present", "deleted", "expired", "child", "uncopied"] {
        drop(store.open_thread("user", thread).await.unwrap());
    }
    let opened = SystemTime::now() - Duration::from_secs(60 * 60);
    File::options()
        .append(true)
        .open(store.thread_dir("user", "present").join(LAST_OPENED_FILE))
        .unwrap()
        .set_modified(opened)
        .unwrap();

    reconcile(&store, "present", present("present", None, 3)).await;
    let copy = store.local_copy("user", "present").await.unwrap().unwrap();
    assert_eq!((copy.saved_parts, copy.cloud), (3, CloudState::Present));
    assert_eq!(
        store.part_numbers("user", "present").await.unwrap(),
        [0, 1, 2]
    );
    // Syncing in the background is not an open, so local retention still applies.
    assert_eq!(opened_at(&store, "present"), opened);
    store
        .reconcile_local_copy(
            "user",
            "present",
            present("present", None, 3),
            |_, _| ready(Err(anyhow::anyhow!("a complete copy downloads nothing"))),
            |_| ready(Ok(None)),
        )
        .await
        .unwrap();

    let _open = store.open_thread("user", "deleted").await.unwrap();
    reconcile(
        &store,
        "deleted",
        status("deleted", json!({ "status": "deleted" })),
    )
    .await;
    assert!(!store.thread_dir("user", "deleted").exists());

    reconcile(&store, "expired", present("expired", None, 1)).await;
    reconcile(&store, "child", present("child", Some("expired"), 1)).await;
    for thread in ["expired", "child", "uncopied"] {
        reconcile(
            &store,
            thread,
            status(thread, json!({ "status": "expired" })),
        )
        .await;
    }
    let listed: Vec<String> = store
        .local_only_threads("user")
        .await
        .unwrap()
        .into_iter()
        .map(|(thread, _)| thread)
        .collect();
    assert_eq!(listed, ["expired"]);
    assert!(!store.thread_dir("user", "child").exists());
    assert!(!store.thread_dir("user", "uncopied").exists());
}

#[tokio::test]
async fn retries_failed_attachment_downloads() {
    let root = tempfile::tempdir().unwrap();
    let store = TranscriptStore::new(root.path().to_owned());
    let with_image = |number| {
        let mut part = part(number);
        part.prompt.as_mut().unwrap().image_uploads = vec![
            serde_json::from_value(json!({
                "name": "a.png", "mediaType": "image/png", "size": 1, "fileId": "file"
            }))
            .unwrap(),
        ];
        part
    };
    let fetch = |from, to| ready(Ok((from..to).rev().map(with_image).collect()));
    store
        .reconcile_local_copy("user", "thread", present("thread", None, 2), fetch, |_| {
            ready(Err(anyhow::anyhow!("offline")))
        })
        .await
        .unwrap();
    let copy = store.local_copy("user", "thread").await.unwrap().unwrap();
    assert_eq!(copy.saved_parts, 0);
    // A deleted file has nothing left to fetch.
    store
        .reconcile_local_copy("user", "thread", present("thread", None, 2), fetch, |_| {
            ready(Ok(None))
        })
        .await
        .unwrap();
    let copy = store.local_copy("user", "thread").await.unwrap().unwrap();
    assert_eq!(copy.saved_parts, 2);
}

#[tokio::test]
async fn writes_under_an_earlier_lease_cannot_recreate_a_removed_copy() {
    let root = tempfile::tempdir().unwrap();
    let store = TranscriptStore::new(root.path().to_owned());
    let (fetching, fetched) = tokio::sync::oneshot::channel();
    let (release, released) = tokio::sync::oneshot::channel::<()>();
    let mut signals = Some((fetching, released));
    let download = store.download_parts("user", "thread", 0, 1, |from, to| {
        let signals = signals.take();
        async move {
            if let Some((fetching, released)) = signals {
                fetching.send(()).unwrap();
                released.await.unwrap();
            }
            Ok((from..to).rev().map(part).collect())
        }
    });
    let queued = store.download_missing_page("user", "thread", 0, 1, |from, to| {
        ready(Ok((from..to).rev().map(part).collect()))
    });
    let remove = async {
        fetched.await.unwrap();
        store.remove_thread("user", "thread").await.unwrap();
        release.send(()).unwrap();
    };

    let (downloaded, queued, ()) = tokio::join!(download, queued, remove);

    assert!(downloaded.is_err());
    assert!(queued.is_err());
    assert!(!store.thread_dir("user", "thread").exists());

    let lease = store.hold_thread("user", "next").await;
    store.remove_thread("user", "next").await.unwrap();
    let next_page = store
        .download_missing_page("user", "next", 0, 1, |from, to| {
            ready(Ok((from..to).rev().map(part).collect()))
        })
        .await;
    assert!(next_page.is_err());
    let attachment = crate::TranscriptAttachmentMeta {
        file_id: Some("file".into()),
        name: "notes.txt".into(),
        media_type: "text/plain".into(),
        size: 4,
        local_path: None,
    };
    let staged = store.pending_attachment_path("user", "file");
    fs::create_dir_all(staged.parent().unwrap()).unwrap();
    fs::write(&staged, "note").unwrap();
    let cached = cache_attachment(&store, "user", "next", &attachment, || async {
        anyhow::bail!("the staged copy is used")
    })
    .await;
    assert!(cached.is_err());
    assert!(
        store
            .save_attachment_metadata("user", "next", &attachment)
            .await
            .is_err()
    );
    assert!(!store.thread_dir("user", "next").exists());
    drop(lease);
    reconcile(&store, "next", present("next", None, 1)).await;
    assert!(store.thread_dir("user", "next").exists());
}
