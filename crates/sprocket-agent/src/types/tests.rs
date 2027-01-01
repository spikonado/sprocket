use super::{CompletionProvider, ModelRoute};

#[test]
fn the_gateway_skips_models_it_publishes_without_usage_weights() {
    let mut route: ModelRoute = serde_json::from_value(serde_json::json!({
        "provider": "moonshotai",
        "usageWeights": null,
    }))
    .unwrap();
    route.provider_model_ids = [("vercel", "moonshotai/kimi-k3.1-pro".to_string())].into();
    assert!(!CompletionProvider::Spikonado.serves(&route));
    assert!(CompletionProvider::Vercel.serves(&route));
}

#[test]
fn deserializes_a_pending_prompt_from_convex_numbers() {
    let context: super::RunContextResponse = serde_json::from_value(serde_json::json!({
        "run": {
            "_id": "jd7run",
            "threadId": "jd7thread",
            "userId": "user_1",
            "repositoryKey": "github.com/acme/robot",
            "selectedModel": "gpt-5.6-sol",
            "completionProvider": "spikonado",
            "reasoningEffort": "medium",
            "fastMode": false,
            "startedAt": 1.0
        },
        "pendingPrompt": {
            "text": "hello",
            "imageUploads": [{
                "name": "robot.png",
                "mediaType": "image/png",
                "size": 42.0,
                "fileId": "file_1",
                "storageId": "file_1"
            }]
        }
    }))
    .expect("run context response");

    let attachment = &context
        .pending_prompt
        .expect("pending prompt")
        .image_uploads[0];
    assert_eq!(attachment.name, "robot.png");
    assert_eq!(attachment.size, 42);
    assert_eq!(attachment.file_id.as_deref(), Some("file_1"));
}
