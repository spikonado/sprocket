use super::*;

#[test]
fn thread_settings_read_current_and_legacy_providers() {
    let mut thread = serde_json::json!({
        "repositoryKey": "github.com/owner/repo",
        "selectedModel": "gpt-6.1-sol",
        "reasoningEffort": "high",
        "serviceTier": "standard"
    });
    let saved: ThreadSettings = serde_json::from_value(thread.clone()).unwrap();
    assert_eq!(
        saved.into_model_settings().provider,
        CompletionProvider::Spikonado
    );

    thread["completionProvider"] = "chatgpt".into();
    let saved: ThreadSettings = serde_json::from_value(thread).unwrap();
    assert_eq!(
        saved.into_model_settings().provider,
        CompletionProvider::Chatgpt
    );
}
