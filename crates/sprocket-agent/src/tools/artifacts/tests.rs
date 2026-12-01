use super::*;

#[test]
fn summaries_add_absolute_paths_for_artifacts_bound_on_this_machine() {
    let listed = |id: &str| ListedArtifact {
        artifact_id: id.into(),
        title: "doc.md".into(),
    };
    let bindings = [ArtifactBinding {
        registration_id: "registration".into(),
        artifact_id: Some("bound".into()),
        local_path: "/other-workspace/docs/doc.md".into(),
        content_hash: String::new(),
        synced_revision: Some(1),
        status: Default::default(),
    }];
    let root = Path::new("/workspace");
    assert_eq!(
        artifact_summary(listed("bound"), &bindings, root),
        json!({"artifactId": "bound", "title": "doc.md", "path": "/other-workspace/docs/doc.md"})
    );
    assert_eq!(
        artifact_summary(listed("cloud"), &bindings, root),
        json!({"artifactId": "cloud", "title": "doc.md"})
    );
}

#[tokio::test]
async fn committed_registration_survives_readback_failure() {
    let directory = tempfile::tempdir().unwrap();
    let store = sprocket_workspace::artifact_bindings::ArtifactBindings::new(
        directory.path(),
        "deployment",
        "user",
        directory.path(),
    );
    let mut bindings = store.lock().await.unwrap();
    let reservation = bindings.reserve("doc.md".into()).unwrap();
    reservation.content_hash = content_hash("original");
    let mut binding = reservation.clone();
    bindings.persist().await.unwrap();
    binding.artifact_id = Some("committed".into());
    let result = persist_registered_artifact(&mut bindings, binding.clone(), "edited", async {
        Err(tool_error(anyhow::anyhow!("Readback failed")))
    })
    .await;
    assert!(result.is_err());
    drop(bindings);

    let recovered = store.snapshot().await.unwrap();
    assert_eq!(recovered, vec![binding]);
}

#[tokio::test]
async fn registration_readback_confirms_matching_bytes_or_preserves_retry_baseline() {
    for published_content in ["edited", "original"] {
        let directory = tempfile::tempdir().unwrap();
        let store = sprocket_workspace::artifact_bindings::ArtifactBindings::new(
            directory.path(),
            "deployment",
            "user",
            directory.path(),
        );
        let mut bindings = store.lock().await.unwrap();
        let reservation = bindings.reserve("doc.md".into()).unwrap();
        reservation.content_hash = content_hash("original");
        let mut binding = reservation.clone();
        bindings.persist().await.unwrap();
        binding.artifact_id = Some("committed".into());
        persist_registered_artifact(&mut bindings, binding.clone(), "edited", async {
            Ok(StoredArtifact {
                id: "committed".into(),
                registration_id: binding.registration_id.clone(),
                content: published_content.into(),
                revision: 1,
            })
        })
        .await
        .unwrap();
        drop(bindings);

        let recovered = store.snapshot().await.unwrap();
        let recovered = &recovered[0];
        if published_content == "edited" {
            assert_eq!(recovered.content_hash, content_hash("edited"));
            assert_eq!(recovered.synced_revision, Some(1));
        } else {
            assert_eq!(recovered, &binding);
        }
    }
}
