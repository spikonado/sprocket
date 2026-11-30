use super::*;

fn remote(content: &str, revision: u64) -> RemoteArtifact {
    RemoteArtifact {
        id: "artifact".into(),
        user_id: "alice".into(),
        repository_key: "repo".into(),
        title: "notes.md".into(),
        content: content.into(),
        revision,
        updated_at: revision,
    }
}

async fn setup() -> (tempfile::TempDir, ArtifactBindings) {
    let dir = tempfile::tempdir().unwrap();
    let store = ArtifactBindings::new(&dir.path().join("data"), "deployment", "alice", dir.path());
    tokio::fs::write(dir.path().join("notes.md"), "initial")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    guard
        .bind(ArtifactBinding {
            registration_id: "registration".into(),
            artifact_id: Some("artifact".into()),
            local_path: "notes.md".into(),
            content_hash: content_hash("initial"),
            synced_revision: Some(1),
            status: ArtifactBindingStatus::Active,
        })
        .unwrap();
    guard.persist().await.unwrap();
    (dir, store)
}

#[tokio::test]
async fn newer_cloud_revision_overwrites_local_edits_and_persists_its_baseline() {
    let (dir, store) = setup().await;
    let path = dir.path().join("notes.md");
    tokio::fs::write(&path, "local edit").await.unwrap();
    let mut guard = store.lock().await.unwrap();
    let mut binding = guard.get("artifact").unwrap().clone();
    assert!(
        reconcile_download(&mut guard, &mut binding, &remote("cloud edit", 2))
            .await
            .unwrap()
    );
    drop(guard);
    assert_eq!(tokio::fs::read_to_string(path).await.unwrap(), "cloud edit");
    let restored = store.snapshot().await.unwrap();
    assert_eq!(restored[0].synced_revision, Some(2));
    assert_eq!(restored[0].content_hash, content_hash("cloud edit"));
}

#[tokio::test]
async fn cloud_wins_even_when_its_new_revision_restores_the_old_content() {
    let (dir, store) = setup().await;
    tokio::fs::write(dir.path().join("notes.md"), "local edit")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    let mut binding = guard.get("artifact").unwrap().clone();
    reconcile_download(&mut guard, &mut binding, &remote("initial", 3))
        .await
        .unwrap();
    assert_eq!(
        tokio::fs::read_to_string(dir.path().join("notes.md"))
            .await
            .unwrap(),
        "initial"
    );
    assert_eq!(binding.synced_revision, Some(3));
}

#[tokio::test]
async fn legacy_baseline_preserves_offline_edits_when_cloud_has_not_changed() {
    let (dir, store) = setup().await;
    tokio::fs::write(dir.path().join("notes.md"), "offline edit")
        .await
        .unwrap();
    let mut guard = store.lock().await.unwrap();
    let mut binding = guard.get("artifact").unwrap().clone();
    binding.synced_revision = None;
    guard.bind(binding.clone()).unwrap();
    guard.persist().await.unwrap();
    assert!(
        !reconcile_download(&mut guard, &mut binding, &remote("initial", 1))
            .await
            .unwrap()
    );
    assert_eq!(
        tokio::fs::read_to_string(dir.path().join("notes.md"))
            .await
            .unwrap(),
        "offline edit"
    );
    assert_eq!(binding.synced_revision, Some(1));
    assert_eq!(binding.content_hash, content_hash("initial"));
}

#[tokio::test]
async fn delayed_subscription_metadata_does_not_restore_a_previous_version() {
    let (dir, store) = setup().await;
    let mut guard = store.lock().await.unwrap();
    let mut binding = guard.get("artifact").unwrap().clone();
    replace_from_cloud(&mut guard, &mut binding, &remote("latest", 3))
        .await
        .unwrap();
    assert!(
        !reconcile_download(&mut guard, &mut binding, &remote("old", 2))
            .await
            .unwrap()
    );
    assert_eq!(
        tokio::fs::read_to_string(dir.path().join("notes.md"))
            .await
            .unwrap(),
        "latest"
    );
}

#[tokio::test]
async fn background_scan_removes_missing_files_and_retries_explicit_cleanup() {
    let (dir, store) = setup().await;
    tokio::fs::remove_file(dir.path().join("notes.md"))
        .await
        .unwrap();
    assert!(live_bindings(&store).await.unwrap().is_empty());
    assert!(store.snapshot().await.unwrap().is_empty());

    let mut guard = store.lock().await.unwrap();
    tokio::fs::write(dir.path().join("notes.md"), "remaining file")
        .await
        .unwrap();
    guard
        .bind(ArtifactBinding {
            registration_id: "registration".into(),
            artifact_id: Some("artifact".into()),
            local_path: "notes.md".into(),
            content_hash: content_hash("initial"),
            synced_revision: Some(1),
            status: ArtifactBindingStatus::PendingDeletion,
        })
        .unwrap();
    guard.persist().await.unwrap();
    drop(guard);
    assert!(live_bindings(&store).await.unwrap().is_empty());
    assert!(!dir.path().join("notes.md").exists());
    assert!(store.snapshot().await.unwrap().is_empty());
}

#[tokio::test]
async fn notifications_are_isolated_by_account_and_repository() {
    let dir = tempfile::tempdir().unwrap();
    let auth = NativeAuthManager::configured_for_test(
        crate::native_auth::NativeAuthConfig {
            workos_client_id: "client_test".into(),
        },
        "http://127.0.0.1/callback".into(),
    );
    let convex = ConvexClients::new("http://127.0.0.1:1".into(), Arc::clone(&auth));
    let watchers = ArtifactWatchers::new(convex, auth, dir.path().into());
    let mut first = watchers.open("alice", "repo", "/first").await;
    let mut other_worktree = watchers.open("alice", "repo", "/second").await;
    let mut other_account = watchers.open("bob", "repo", "/first").await;
    let mut other_project = watchers.open("alice", "other", "/first").await;
    watchers.publish("alice", "repo", vec!["artifact".into()]);
    assert_eq!(
        first.receiver().recv().await.unwrap().artifact_ids,
        ["artifact"]
    );
    assert_eq!(
        other_worktree.receiver().recv().await.unwrap().artifact_ids,
        ["artifact"]
    );
    assert!(other_account.receiver().try_recv().is_err());
    assert!(other_project.receiver().try_recv().is_err());
}
