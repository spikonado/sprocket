use super::*;

fn request(json: serde_json::Value) -> AgentLaunchRequest {
    serde_json::from_value(json).expect("valid agent request")
}

fn base_request() -> serde_json::Value {
    serde_json::json!({
        "userId": "user-1",
        "submissionId": "submission-1",
        "prompt": "Build it",
        "fileIds": [],
        "selectedModel": "gpt-5.6-sol",
        "reasoningEffort": "medium",
        "fastMode": false,
        "workspacePath": "/workspace"
    })
}

#[test]
fn reads_recovery_requests_saved_with_storage_ids() {
    let mut json = base_request();
    json.as_object_mut().unwrap().remove("fileIds");
    json["storageIds"] = serde_json::json!([]);
    assert!(request(json).file_ids.is_empty());
}

#[test]
fn defaults_older_requests_to_spikonado() {
    assert_eq!(
        request(base_request()).completion_provider,
        CompletionProvider::Spikonado
    );
}

#[test]
fn reads_legacy_recovery_tiers_and_writes_the_selected_tier() {
    for (fast, tier) in [(false, "standard"), (true, "fast")] {
        let mut json = base_request();
        json["fastMode"] = fast.into();
        let recovered = request(json);
        assert_eq!(recovered.service_tier, tier);
        let saved = serde_json::to_value(recovered).unwrap();
        assert_eq!(saved["serviceTier"], tier);
        assert!(saved.get("fastMode").is_none());
    }
    let mut json = base_request();
    json.as_object_mut().unwrap().remove("fastMode");
    json["serviceTier"] = "ultrafast".into();
    assert_eq!(request(json).service_tier, "ultrafast");
}

#[tokio::test]
async fn commands_pick_up_blender_installed_during_a_run() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    assert!(
        !command_environment(&host)
            .await
            .iter()
            .any(|(key, _)| key == "BLENDER_USER_CONFIG")
    );

    let bin = host.blender.bin_dir();
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(
        bin.join(format!("blender{}", std::env::consts::EXE_SUFFIX)),
        "native app",
    )
    .unwrap();
    let installed = command_environment(&host).await;
    assert!(installed.contains(&(
        "BLENDER_USER_CONFIG".into(),
        directory.path().join("blender/config").into_os_string(),
    )));
    let path = installed.iter().find(|(key, _)| key == "PATH").unwrap();
    assert_eq!(std::env::split_paths(&path.1).next().unwrap(), bin);
}
