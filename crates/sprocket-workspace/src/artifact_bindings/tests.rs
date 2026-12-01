use super::*;

#[test]
fn cancelled_download_finishes_file_and_baseline_before_unlocking() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap();
    runtime.block_on(async {
        let dir = tempfile::tempdir().unwrap();
        let store =
            ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
        std::fs::write(dir.path().join("notes.md"), "old").unwrap();
        let mut guard = store.lock().await.unwrap();
        let mut binding = guard.reserve("notes.md".into()).unwrap().clone();
        binding.artifact_id = Some("artifact".into());
        binding.content_hash = content_hash("old");
        binding.synced_revision = Some(1);
        guard.bind(binding.clone()).unwrap();
        guard.persist().await.unwrap();

        let (release, wait) = std::sync::mpsc::channel();
        let (started, ready) = tokio::sync::oneshot::channel();
        let blocker = tokio::task::spawn_blocking(move || {
            started.send(()).unwrap();
            wait.recv().unwrap();
        });
        ready.await.unwrap();
        binding.content_hash = content_hash("downloaded");
        binding.synced_revision = Some(2);
        let mut relative = binding.clone();
        relative.local_path = "notes.md".into();
        let mut download = Box::pin(guard.replace_content(relative, "downloaded"));
        assert!(
            std::future::poll_fn(|cx| {
                std::task::Poll::Ready(std::future::Future::poll(download.as_mut(), cx))
            })
            .await
            .is_pending()
        );
        drop(download);
        drop(guard);
        release.send(()).unwrap();
        blocker.await.unwrap();

        let recovered = store.snapshot().await.unwrap();
        assert_eq!(recovered, [binding]);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("notes.md")).unwrap(),
            "downloaded"
        );
    });
}

#[tokio::test]
async fn deletion_removes_local_files_and_bindings_and_allows_readding() {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    save_new_file(dir.path(), "notes.md", "source")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    let binding = guard.reserve("notes.md".into()).unwrap();
    binding.artifact_id = Some("deleted".into());
    let old_registration = binding.registration_id.clone();
    let pending_registration = guard
        .reserve("pending.md".into())
        .unwrap()
        .registration_id
        .clone();
    guard.persist().await.unwrap();
    guard.delete_artifact(dir.path(), "deleted").await.unwrap();
    guard.delete_artifact(dir.path(), "deleted").await.unwrap();
    drop(guard);
    let mut guard = store.lock().await.unwrap();
    assert!(guard.get("deleted").is_none());
    assert!(
        guard
            .bindings
            .iter()
            .any(|binding| binding.registration_id == pending_registration)
    );
    assert_ne!(
        guard.reserve("notes.md".into()).unwrap().registration_id,
        old_registration
    );
    assert!(!dir.path().join("notes.md").exists());
}

#[tokio::test]
async fn deletion_handles_absolute_paths_and_already_missing_files() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let path = outside.path().join("notes.md");
    std::fs::write(&path, "source").unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    for (id, path) in [
        ("absolute", path.to_str().unwrap()),
        ("missing", "missing.md"),
    ] {
        guard.reserve(path.into()).unwrap().artifact_id = Some(id.into());
    }
    guard.persist().await.unwrap();
    guard.delete_artifact(dir.path(), "absolute").await.unwrap();
    guard.delete_artifact(dir.path(), "missing").await.unwrap();
    drop(guard);
    assert!(!path.exists());
    assert!(store.snapshot().await.unwrap().is_empty());
}

#[tokio::test]
async fn deletion_failure_keeps_the_binding_and_does_not_remove_directories() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    std::fs::create_dir(&path).unwrap();
    std::fs::write(path.join("keep.md"), "source").unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    guard.reserve("notes.md".into()).unwrap().artifact_id = Some("artifact".into());
    guard.persist().await.unwrap();
    assert!(guard.delete_artifact(dir.path(), "artifact").await.is_err());
    assert_eq!(
        guard.get("artifact").unwrap().status,
        ArtifactBindingStatus::PendingDeletion
    );
    drop(guard);
    assert_eq!(
        store.snapshot().await.unwrap()[0].status,
        ArtifactBindingStatus::PendingDeletion
    );
    assert_eq!(
        std::fs::read_to_string(path.join("keep.md")).unwrap(),
        "source"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn deletion_unlinks_a_registered_symlink_without_deleting_its_target() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("target.md"), "source").unwrap();
    let link = dir.path().join("notes.md");
    std::os::unix::fs::symlink("target.md", &link).unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    guard.reserve("notes.md".into()).unwrap().artifact_id = Some("artifact".into());
    guard.persist().await.unwrap();
    drop(guard);
    let reopened =
        ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = reopened.lock().await.unwrap();
    let mut binding = guard.get("artifact").unwrap().clone();
    binding.local_path = "notes.md".into();
    binding.content_hash = content_hash("downloaded");
    binding.synced_revision = Some(2);
    guard.replace_content(binding, "downloaded").await.unwrap();
    guard.delete_artifact(dir.path(), "artifact").await.unwrap();
    assert!(std::fs::symlink_metadata(link).is_err());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("target.md")).unwrap(),
        "downloaded"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn reservation_reports_non_utf8_resolved_paths_as_errors() {
    use std::os::unix::ffi::OsStringExt;

    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join(std::ffi::OsString::from_vec(vec![0xff]));
    std::fs::create_dir(&target).unwrap();
    std::fs::write(target.join("notes.md"), "source").unwrap();
    std::os::unix::fs::symlink(&target, dir.path().join("link")).unwrap();
    let file = crate::read_artifact_file(dir.path(), "link/notes.md")
        .await
        .unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    let error = guard.reserve(file.local_path).unwrap_err();
    assert!(error.to_string().contains("UTF-8"));
}

#[cfg(unix)]
#[tokio::test]
async fn binding_paths_resolve_symlink_parents_before_dot_dot_for_existing_and_missing_files() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir(outside.path().join("sub")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("sub"), dir.path().join("link")).unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    for name in ["existing.md", "missing.md"] {
        if name == "existing.md" {
            std::fs::write(outside.path().join(name), "artifact").unwrap();
        }
        std::fs::write(dir.path().join(name), "unrelated").unwrap();
        let path = format!("link/../{name}");
        let mut binding = guard.reserve(path.clone()).unwrap().clone();
        binding.artifact_id = Some(name.into());
        binding.local_path = path.clone();
        guard.bind(binding).unwrap();
        guard.persist().await.unwrap();
        assert_eq!(
            Path::new(&guard.get(name).unwrap().local_path),
            outside.path().canonicalize().unwrap().join(name)
        );
        assert_eq!(
            guard
                .at_path(dir.path(), &path)
                .await
                .unwrap()
                .unwrap()
                .artifact_id
                .as_deref(),
            Some(name)
        );
        guard.delete_artifact(dir.path(), name).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join(name)).unwrap(),
            "unrelated"
        );
        assert!(!outside.path().join(name).exists());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn migration_deletes_the_file_named_by_a_symlink_parent_and_dot_dot() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir(outside.path().join("sub")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("sub"), dir.path().join("link")).unwrap();
    std::fs::write(outside.path().join("notes.md"), "artifact").unwrap();
    std::fs::write(dir.path().join("notes.md"), "unrelated").unwrap();
    let root = dir.path().join("artifact-bindings");
    write_legacy_registry(
        &root,
        "deployment",
        "alice",
        dir.path(),
        serde_json::json!([
            {"registration_id": "legacy", "artifact_id": "artifact",
             "local_path": "link/../notes.md", "content_hash": "baseline"}
        ]),
    );
    let store = ArtifactBindings::new(&root, "deployment", "alice", dir.path());
    drop(store.lock().await.unwrap());
    let reopened = ArtifactBindings::new(&root, "deployment", "alice", dir.path());
    let mut guard = reopened.lock().await.unwrap();
    guard.delete_artifact(dir.path(), "artifact").await.unwrap();
    assert!(!outside.path().join("notes.md").exists());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("notes.md")).unwrap(),
        "unrelated"
    );
}

#[tokio::test]
async fn colliding_bindings_load_without_merging_files() {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    tokio::fs::create_dir_all(&store.directory).await.unwrap();
    save_new_file(dir.path(), "notes.md", "untouched")
        .await
        .unwrap();
    let colliding = serde_json::json!([
        {"registration_id": "first-registration", "artifact_id": "first",
         "local_path": "notes.md", "content_hash": "first-baseline"},
        {"registration_id": "second-registration", "artifact_id": "second",
         "local_path": "./notes.md", "content_hash": "second-baseline"}
    ]);
    tokio::fs::write(
        store.directory.join("bindings.json"),
        serde_json::to_vec(&colliding).unwrap(),
    )
    .await
    .unwrap();
    let mut guard = store.lock().await.unwrap();
    assert_eq!(guard.bindings.len(), 2);
    assert_eq!(guard.get("first").unwrap().content_hash, "first-baseline");
    assert_eq!(
        guard.get("second").unwrap().registration_id,
        "second-registration"
    );
    assert_eq!(
        conflicting_binding_ids(dir.path(), &guard.bindings)
            .await
            .len(),
        2
    );
    assert!(guard.at_path(dir.path(), "notes.md").await.is_err());
    assert!(guard.delete_artifact(dir.path(), "first").await.is_err());
    assert!(guard.get("first").is_some());
    assert!(guard.get("second").is_some());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("notes.md")).unwrap(),
        "untouched"
    );
    assert!(
        guard
            .validate_destination(dir.path(), guard.get("second").unwrap())
            .await
            .is_err()
    );
    let mut rebound = guard.get("second").unwrap().clone();
    rebound.local_path = "second.md".into();
    save_new_file(dir.path(), &rebound.local_path, "second artifact")
        .await
        .unwrap();
    guard
        .validate_destination(dir.path(), &rebound)
        .await
        .unwrap();
    guard.bind(rebound).unwrap();
    guard.persist().await.unwrap();
    assert!(
        conflicting_binding_ids(dir.path(), &guard.bindings)
            .await
            .is_empty()
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("notes.md")).unwrap(),
        "untouched"
    );
    guard.delete_artifact(dir.path(), "first").await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.path().join("second.md")).unwrap(),
        "second artifact"
    );
    drop(guard);
    let guard = store.lock().await.unwrap();
    assert_eq!(guard.bindings.len(), 1);
    assert_eq!(
        Path::new(&guard.get("second").unwrap().local_path),
        dir.path().join("second.md").canonicalize().unwrap()
    );
}

#[tokio::test]
async fn bindings_survive_restart_share_workspaces_and_isolate_accounts() {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(dir.path(), "deployment", "alice", Path::new("/ws"));
    let mut guard = store.lock().await.unwrap();
    let entry = guard.reserve("notes.md".into()).unwrap();
    entry.artifact_id = Some("artifact".into());
    entry.content_hash = content_hash("hello");
    guard.persist().await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(50), store.lock())
            .await
            .is_err()
    );
    drop(guard);
    let reopened = ArtifactBindings::new(dir.path(), "deployment", "alice", Path::new("/ws"));
    assert_eq!(
        reopened
            .lock()
            .await
            .unwrap()
            .get("artifact")
            .unwrap()
            .local_path,
        canonical_path(Path::new("/ws/notes.md")).to_str().unwrap()
    );
    assert!(
        ArtifactBindings::new(dir.path(), "deployment/", "alice", Path::new("/other"))
            .lock()
            .await
            .unwrap()
            .get("artifact")
            .is_some()
    );
    for (deployment, user, workspace) in [("other", "alice", "/ws"), ("deployment", "bob", "/ws")] {
        assert!(
            ArtifactBindings::new(dir.path(), deployment, user, Path::new(workspace))
                .lock()
                .await
                .unwrap()
                .bindings
                .is_empty()
        );
    }
}

#[tokio::test]
async fn saves_relative_and_absolute_paths_without_overwriting() {
    let dir = tempfile::tempdir().unwrap();
    save_new_file(dir.path(), "nested/doc.md", "hello")
        .await
        .unwrap();
    save_new_file(dir.path(), "nested/doc.md", "hello")
        .await
        .unwrap();
    assert!(
        save_new_file(dir.path(), "nested/doc.md", "changed")
            .await
            .is_err()
    );
    let path = dir.path().join("absolute.md");
    save_new_file(Path::new("/unused"), path.to_str().unwrap(), "absolute")
        .await
        .unwrap();
    assert_eq!(
        tokio::fs::read_to_string(dir.path().join("nested/doc.md"))
            .await
            .unwrap(),
        "hello"
    );
}

#[tokio::test]
async fn equivalent_paths_cannot_bind_different_artifacts() {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    save_new_file(dir.path(), "doc.md", "hello").await.unwrap();
    let mut guard = store.lock().await.unwrap();
    let mut binding = guard.reserve("doc.md".into()).unwrap().clone();
    binding.artifact_id = Some("first".into());
    guard.bind(binding.clone()).unwrap();
    binding.artifact_id = Some("second".into());
    for path in [
        "./doc.md".to_string(),
        dir.path().join("doc.md").to_str().unwrap().to_string(),
    ] {
        binding.local_path = path;
        assert!(
            guard
                .validate_destination(dir.path(), &binding)
                .await
                .is_err()
        );
    }
}

fn write_legacy_registry(
    root: &Path,
    deployment: &str,
    user: &str,
    workspace: &Path,
    bindings: serde_json::Value,
) -> PathBuf {
    let workspace = workspace
        .canonicalize()
        .unwrap_or_else(|_| workspace.to_path_buf());
    let identity = serde_json::to_vec(&(deployment, user, workspace)).unwrap();
    let directory = root.join(hex::encode(Sha256::digest(identity)));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("bindings.json");
    std::fs::write(&path, serde_json::to_vec(&bindings).unwrap()).unwrap();
    path
}

#[tokio::test]
async fn migration_imports_known_workspaces_without_replacing_an_existing_binding() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("artifact-bindings");
    let first = dir.path().join("first");
    let second = dir.path().join("second");
    std::fs::create_dir_all(&first).unwrap();
    std::fs::create_dir_all(&second).unwrap();
    save_new_file(&first, "notes.md", "first copy")
        .await
        .unwrap();
    save_new_file(&second, "notes.md", "second copy")
        .await
        .unwrap();
    std::fs::write(
        dir.path().join("project-attachments.json"),
        serde_json::to_vec(&serde_json::json!([
            {"workspacePath": second}, {"workspacePath": first}
        ]))
        .unwrap(),
    )
    .unwrap();
    let legacy_first = write_legacy_registry(
        &root,
        "deployment",
        "alice",
        &first,
        serde_json::json!([
            {"registration_id": "first", "artifact_id": "artifact",
             "local_path": "./notes.md", "content_hash": "first-baseline"}
        ]),
    );
    let legacy_second = write_legacy_registry(
        &root,
        "deployment",
        "alice",
        &second,
        serde_json::json!([
            {"registration_id": "duplicate", "artifact_id": "artifact",
             "local_path": "notes.md", "content_hash": "second-baseline"},
            {"registration_id": "other", "artifact_id": "other",
             "local_path": "other.md", "content_hash": "other-baseline"}
        ]),
    );
    let other_account = write_legacy_registry(
        &root,
        "deployment",
        "bob",
        &first,
        serde_json::json!([
            {"registration_id": "bob", "artifact_id": "private",
             "local_path": "notes.md", "content_hash": "private-baseline"}
        ]),
    );
    let store = ArtifactBindings::new(&root, "deployment", "alice", &first);
    let mut guard = store.lock().await.unwrap();
    assert_eq!(guard.bindings.len(), 2);
    let binding = guard.get("artifact").unwrap();
    assert_eq!(
        Path::new(&binding.local_path),
        first.join("notes.md").canonicalize().unwrap()
    );
    assert_eq!(binding.content_hash, "first-baseline");
    assert_eq!(binding.synced_revision, None);
    assert_eq!(binding.status, ArtifactBindingStatus::Active);
    assert!(!legacy_first.exists());
    assert!(!legacy_second.exists());
    assert!(other_account.exists());
    let mut rebound = binding.clone();
    rebound.local_path = second.join("notes.md").to_str().unwrap().into();
    rebound.synced_revision = Some(42);
    guard.bind(rebound).unwrap();
    guard.persist().await.unwrap();
    drop(guard);
    let reopened = ArtifactBindings::new(&root, "deployment", "alice", &second);
    let mut guard = reopened.lock().await.unwrap();
    assert_eq!(guard.get("artifact").unwrap().synced_revision, Some(42));
    assert_eq!(
        Path::new(&guard.get("artifact").unwrap().local_path),
        second.join("notes.md").canonicalize().unwrap()
    );
    assert_eq!(
        std::fs::read_to_string(first.join("notes.md")).unwrap(),
        "first copy"
    );
    assert_eq!(
        std::fs::read_to_string(second.join("notes.md")).unwrap(),
        "second copy"
    );
    assert!(guard.forget_artifact("artifact"));
    guard.persist().await.unwrap();
    drop(guard);
    assert!(store.lock().await.unwrap().get("artifact").is_none());
}

#[tokio::test]
async fn invalid_legacy_registry_is_not_overwritten_or_discarded() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("artifact-bindings");
    let legacy = write_legacy_registry(
        &root,
        "deployment",
        "alice",
        dir.path(),
        serde_json::json!({"unexpected": "data"}),
    );
    let bytes = std::fs::read(&legacy).unwrap();
    let store = ArtifactBindings::new(&root, "deployment", "alice", dir.path());
    assert!(store.lock().await.is_err());
    assert_eq!(std::fs::read(legacy).unwrap(), bytes);
    assert!(!store.directory.join("bindings.json").exists());
}

#[tokio::test]
async fn concurrent_workspaces_keep_each_others_updates() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("artifact-bindings");
    let mut tasks = tokio::task::JoinSet::new();
    for index in 0..8 {
        let store = ArtifactBindings::new(
            &root,
            "deployment",
            "alice",
            &dir.path().join(format!("workspace-{index}")),
        );
        tasks.spawn(async move {
            let mut guard = store.lock().await.unwrap();
            guard.reserve("notes.md".into()).unwrap().artifact_id =
                Some(format!("artifact-{index}"));
            guard.persist().await.unwrap();
        });
    }
    while let Some(result) = tasks.join_next().await {
        result.unwrap();
    }
    let store = ArtifactBindings::new(&root, "deployment", "alice", dir.path());
    assert_eq!(store.snapshot().await.unwrap().len(), 8);
}

#[tokio::test]
async fn missing_file_untracks_without_remembering_the_old_destination() {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    save_new_file(dir.path(), "notes.md", "hello")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    guard.reserve("notes.md".into()).unwrap().artifact_id = Some("artifact".into());
    guard.persist().await.unwrap();
    assert!(!guard.remove_missing_files().await.unwrap());
    std::fs::remove_file(dir.path().join("notes.md")).unwrap();
    assert!(guard.remove_missing_files().await.unwrap());
    drop(guard);
    assert!(store.snapshot().await.unwrap().is_empty());
    let path = store.default_content_path("artifact", "notes.md");
    save_new_file(dir.path(), path.to_str().unwrap(), "reopened")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    guard
        .reserve(path.to_str().unwrap().into())
        .unwrap()
        .artifact_id = Some("artifact".into());
    guard.persist().await.unwrap();
    assert_eq!(Path::new(&guard.get("artifact").unwrap().local_path), path);
    assert!(!dir.path().join("notes.md").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn inaccessible_paths_remain_tracked_while_missing_files_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink("loop.md", dir.path().join("loop.md")).unwrap();
    std::fs::write(dir.path().join("healthy.md"), "healthy").unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    let mut guard = store.lock().await.unwrap();
    for name in ["missing.md", "loop.md", "healthy.md"] {
        guard.reserve(name.into()).unwrap().artifact_id = Some(name.into());
    }
    guard.persist().await.unwrap();
    assert!(guard.remove_missing_files().await.unwrap());
    drop(guard);
    let guard = store.lock().await.unwrap();
    assert_eq!(guard.bindings.len(), 2);
    assert!(guard.get("loop.md").is_some());
    assert!(guard.get("healthy.md").is_some());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("healthy.md")).unwrap(),
        "healthy"
    );
}
