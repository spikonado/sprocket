use super::*;
use std::fs;

fn init_repo_with_origin(path: &std::path::Path, origin: &str) {
    fs::create_dir_all(path).expect("project dir");
    gix::init(path).expect("gix init");
    let config_path = path.join(".git/config");
    let mut config = fs::read_to_string(&config_path).expect("read config");
    config.push_str(&format!("\n[remote \"origin\"]\n\turl = {origin}\n"));
    fs::write(config_path, config).expect("write config");
}

fn attachment_record(
    workspace_path: impl Into<String>,
    repository_key: &str,
    last_used_at: u64,
) -> ProjectAttachmentRecord {
    ProjectAttachmentRecord {
        workspace_path: workspace_path.into(),
        repository_key: repository_key.into(),
        attachment_key: format!("remote:{repository_key}"),
        display_name: repository_key.into(),
        availability: WorkspaceAvailability::Available,
        last_validated_at: last_used_at,
        last_used_at,
        last_message_sent_at: 0,
        unavailable_reason: None,
        previous_repository_key: None,
    }
}

#[tokio::test]
async fn attach_keeps_the_first_directory_for_a_repository() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("main");
    let second = temp_root.path().join("feature");
    let origin = "https://github.com/spikonado/sprocket.git";
    init_repo_with_origin(&first, origin);
    init_repo_with_origin(&second, origin);
    let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());

    let attached_first = store
        .attach(AttachProjectRequest {
            workspace_path: first.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach first worktree");
    let error = store
        .attach(AttachProjectRequest {
            workspace_path: second.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect_err("reject second worktree");

    let listed = store.list().await.expect("list");
    assert!(error.to_string().contains(&attached_first.workspace_path));
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].workspace_path, attached_first.workspace_path);
    assert_eq!(listed[0].repository_key, attached_first.repository_key);
}

#[tokio::test]
async fn attach_keeps_unrelated_directories_with_the_same_name() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("clients/project");
    let second = temp_root.path().join("archive/project");
    fs::create_dir_all(&first).expect("first project");
    fs::create_dir_all(&second).expect("second project");
    let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());

    let attached_first = store
        .attach(AttachProjectRequest {
            workspace_path: first.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach first project");
    let attached_second = store
        .attach(AttachProjectRequest {
            workspace_path: second.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach second project");

    let listed = store.list().await.expect("list");
    assert_eq!(
        attached_first.repository_key,
        attached_second.repository_key
    );
    assert_ne!(
        attached_first.attachment_key,
        attached_second.attachment_key
    );
    assert_eq!(listed.len(), 2);
}

#[tokio::test]
async fn explicit_reconnect_replaces_the_directory_for_a_repository() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("main");
    let second = temp_root.path().join("feature");
    let origin = "https://github.com/spikonado/sprocket.git";
    init_repo_with_origin(&first, origin);
    init_repo_with_origin(&second, origin);
    let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());

    let attached_first = store
        .attach(AttachProjectRequest {
            workspace_path: first.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach first worktree");
    let attached_second = store
        .attach(AttachProjectRequest {
            workspace_path: second.to_string_lossy().to_string(),
            replace_workspace_path: Some(attached_first.workspace_path),
        })
        .await
        .expect("reconnect to second worktree");

    let listed = store.list().await.expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].workspace_path, attached_second.workspace_path);
    assert_eq!(listed[0].repository_key, attached_second.repository_key);
}

#[tokio::test]
async fn reconnect_rejects_a_repository_attached_at_another_path() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("first");
    let second = temp_root.path().join("second");
    let duplicate_second = temp_root.path().join("duplicate-second");
    init_repo_with_origin(&first, "https://github.com/spikonado/first.git");
    init_repo_with_origin(&second, "https://github.com/spikonado/second.git");
    init_repo_with_origin(&duplicate_second, "https://github.com/spikonado/second.git");
    let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());

    let attached_first = store
        .attach(AttachProjectRequest {
            workspace_path: first.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach first repository");
    let attached_second = store
        .attach(AttachProjectRequest {
            workspace_path: second.to_string_lossy().to_string(),
            replace_workspace_path: None,
        })
        .await
        .expect("attach second repository");

    let error = store
        .attach(AttachProjectRequest {
            workspace_path: duplicate_second.to_string_lossy().to_string(),
            replace_workspace_path: Some(attached_first.workspace_path.clone()),
        })
        .await
        .expect_err("reject already attached replacement repository");

    let listed = store.list().await.expect("list");
    assert!(error.to_string().contains(&attached_second.workspace_path));
    assert_eq!(listed.len(), 2);
    assert!(
        listed
            .iter()
            .any(|attachment| attachment.workspace_path == attached_first.workspace_path)
    );
    assert!(
        listed
            .iter()
            .any(|attachment| attachment.workspace_path == attached_second.workspace_path)
    );
}

#[tokio::test]
async fn run_workspace_does_not_replace_the_first_attached_directory() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("main");
    let second = temp_root.path().join("feature");
    let origin = "https://github.com/spikonado/sprocket.git";
    init_repo_with_origin(&first, origin);
    init_repo_with_origin(&second, origin);
    let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());

    let attached_first = store
        .resolve_run_workspace(first.to_string_lossy().to_string())
        .await
        .expect("resolve first worktree");
    let resolved_second = store
        .resolve_run_workspace(second.to_string_lossy().to_string())
        .await
        .expect("resolve second worktree");

    let listed = store.list().await.expect("list");
    assert_eq!(resolved_second.workspace_path, second.to_string_lossy());
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].workspace_path, attached_first.workspace_path);
}

#[tokio::test]
async fn list_migrates_duplicate_repository_attachments() {
    let temp_root = tempfile::tempdir().expect("temp dir");
    let first = temp_root.path().join("main");
    let second = temp_root.path().join("feature");
    let origin = "https://github.com/spikonado/sprocket.git";
    init_repo_with_origin(&first, origin);
    init_repo_with_origin(&second, origin);
    fs::write(
        temp_root.path().join(PROJECT_ATTACHMENTS_FILE),
        serde_json::to_string(&vec![
            attachment_record(first.to_string_lossy(), "github.com/spikonado/sprocket", 1),
            attachment_record(second.to_string_lossy(), "github.com/spikonado/sprocket", 2),
        ])
        .expect("serialize attachments"),
    )
    .expect("write attachments");

    let listed = ProjectAttachmentStore::new(temp_root.path().to_path_buf())
        .list()
        .await
        .expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].workspace_path, first.to_string_lossy());

    let persisted: Vec<ProjectAttachmentRecord> = serde_json::from_str(
        &fs::read_to_string(temp_root.path().join(PROJECT_ATTACHMENTS_FILE))
            .expect("read attachments"),
    )
    .expect("parse attachments");
    assert_eq!(persisted.len(), 1);
    assert_eq!(persisted[0].workspace_path, first.to_string_lossy());
}

#[test]
fn duplicate_winner_does_not_depend_on_hash_map_order() {
    let earlier = attachment_record("/worktrees/earlier", "repository", 1);
    let lexical_tie = attachment_record("/worktrees/a-first", "repository", 1);
    let later = attachment_record("/worktrees/later", "repository", 1);

    for records in [
        [&earlier, &lexical_tie, &later],
        [&later, &earlier, &lexical_tie],
    ] {
        let mut attachments = records
            .into_iter()
            .map(|record| (record.workspace_path.clone(), record.clone()))
            .collect();

        assert!(deduplicate_repository_attachments(&mut attachments, None));
        assert_eq!(
            attachments.keys().collect::<Vec<_>>(),
            vec![&lexical_tie.workspace_path]
        );
    }
}

#[tokio::test]
async fn list_replaces_the_repository_key_when_git_identity_changes() {
    let temp_root = std::env::temp_dir().join(format!(
        "sprocket-project-attachments-rekey-{}",
        crate::now_ms()
    ));
    fs::create_dir_all(&temp_root).expect("temp dir");
    let workspace = temp_root.join("checkout");
    fs::create_dir_all(&workspace).expect("workspace dir");
    gix::init(&workspace).expect("gix init");
    let config_path = workspace.join(".git/config");
    let mut config = fs::read_to_string(&config_path).expect("read config");
    config.push_str("\n[remote \"origin\"]\n\turl = https://github.com/spikonado/sprocket.git\n");
    fs::write(config_path, config).expect("write config");
    fs::write(
        temp_root.join(PROJECT_ATTACHMENTS_FILE),
        serde_json::json!([{
            "workspacePath": workspace.to_string_lossy(),
            "repositoryKey": "previous-key",
            "attachmentKey": "remote:previous-key",
            "displayName": "checkout",
            "availability": "available",
            "lastValidatedAt": 1,
            "lastUsedAt": 2
        }])
        .to_string(),
    )
    .expect("write attachments");

    let listed = ProjectAttachmentStore::new(temp_root.clone())
        .list()
        .await
        .expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].repository_key, "github.com/spikonado/sprocket");
    assert!(!repository_key_matches(&listed[0], "previous-key"));
    assert!(repository_key_matches(
        &listed[0],
        "github.com/spikonado/sprocket"
    ));

    let persisted: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(temp_root.join(PROJECT_ATTACHMENTS_FILE)).expect("read attachments"),
    )
    .expect("parse attachments");
    assert_eq!(
        persisted[0]["repositoryKey"],
        "github.com/spikonado/sprocket"
    );

    let _ = fs::remove_dir_all(temp_root);
}

#[tokio::test]
async fn gaining_an_origin_keeps_the_folder_key_until_its_threads_move() {
    for resolve_run in [false, true] {
        let temp_root = tempfile::tempdir().expect("temp dir");
        let workspace = temp_root.path().join("checkout");
        fs::create_dir_all(&workspace).expect("workspace dir");
        gix::init(&workspace).expect("gix init");
        let store = ProjectAttachmentStore::new(temp_root.path().to_path_buf());
        let attached = store
            .attach(AttachProjectRequest {
                workspace_path: workspace.to_string_lossy().into_owned(),
                replace_workspace_path: None,
            })
            .await
            .expect("attach project");
        assert_eq!(attached.repository_key, "checkout");
        let config_path = workspace.join(".git/config");
        let config = fs::read_to_string(&config_path).expect("read config");
        fs::write(
            &config_path,
            config + "\n[remote \"origin\"]\n\turl = https://github.com/example/checkout.git\n",
        )
        .expect("add origin");

        if resolve_run {
            store
                .resolve_run_workspace(attached.workspace_path.clone())
                .await
                .expect("resolve run");
        }
        let listed = ProjectAttachmentStore::new(temp_root.path().to_path_buf())
            .list()
            .await
            .expect("list");
        assert_eq!(listed[0].repository_key, "github.com/example/checkout");
        assert_eq!(
            listed[0].previous_repository_key.as_deref(),
            Some("checkout")
        );

        let reloaded = ProjectAttachmentStore::new(temp_root.path().to_path_buf());
        reloaded
            .finish_repository_key_move(&attached.workspace_path, "checkout")
            .await
            .expect("finish move");
        let listed = reloaded.list().await.expect("list after move");
        assert_eq!(listed[0].previous_repository_key, None);
    }
}
