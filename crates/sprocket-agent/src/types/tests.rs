use rig::completion::Message;
use rig::message::{AssistantContent, DocumentSourceKind, ImageMediaType, UserContent};

use super::{
    AgentHistoryContent, AgentHistoryMessage, AgentHistoryRole, AgentHistoryToolResultItem,
    CompletionProvider, ModelRoute, deserialize_agent_history,
};

#[test]
fn providers_address_catalog_models_by_their_own_ids() {
    let mut route: ModelRoute =
        serde_json::from_value(serde_json::json!({"provider": "anthropic"})).unwrap();
    route.provider_model_ids = [
        ("anthropic", "claude-opus-5-5".to_string()),
        ("vercel", "anthropic/claude-opus-5.5".to_string()),
        ("google-vertex", "claude-opus-5-5@default".to_string()),
        ("azure", "claude-opus-5-5".to_string()),
        ("neon", "claude-opus-5-5".to_string()),
    ]
    .into();
    let id = |provider: CompletionProvider| provider.model_id("opus-5.5", &route);
    assert_eq!(id(CompletionProvider::Spikonado), Some("opus-5.5"));
    assert_eq!(id(CompletionProvider::Claude), Some("opus-5.5"));
    assert_eq!(id(CompletionProvider::Anthropic), Some("claude-opus-5-5"));
    assert_eq!(
        id(CompletionProvider::Vercel),
        Some("anthropic/claude-opus-5.5")
    );
    assert_eq!(id(CompletionProvider::Openrouter), None);
    assert_eq!(id(CompletionProvider::Openai), None);
    assert_eq!(id(CompletionProvider::Muse), None);
    assert_eq!(id(CompletionProvider::Vertex), Some("claude-opus-5-5"));
    assert_eq!(id(CompletionProvider::Azure), Some("claude-opus-5-5"));
    assert_eq!(id(CompletionProvider::Neon), Some("claude-opus-5-5"));
    assert_eq!(id(CompletionProvider::Google), None);
    assert_eq!(id(CompletionProvider::Xai), None);
    assert_eq!(id(CompletionProvider::Grok), None);

    route.vendor = "deepseek".to_string();
    assert!(!CompletionProvider::Vertex.serves(&route));
    assert!(!CompletionProvider::Azure.serves(&route));
    assert!(!CompletionProvider::Neon.serves(&route));
    assert!(!CompletionProvider::Claude.serves(&route));

    let meta: ModelRoute = serde_json::from_value(serde_json::json!({
        "provider": "meta",
        "modelsDevId": "meta/muse-wonder-full",
        "usageWeights": null,
    }))
    .unwrap();
    assert_eq!(
        CompletionProvider::Muse.model_id("muse-wonder-full-1.0", &meta),
        Some("muse-wonder-full-1.0")
    );
    assert!(!CompletionProvider::Spikonado.serves(&meta));

    let grok: ModelRoute = serde_json::from_value(serde_json::json!({"provider": "xai"})).unwrap();
    assert_eq!(
        CompletionProvider::Grok.model_id("grok-4.7", &grok),
        Some("grok-4.7")
    );
    assert_eq!(
        CompletionProvider::Xai.model_id("grok-4.7", &grok),
        Some("grok-4.7")
    );
    assert!(!CompletionProvider::Openai.serves(&grok));
}

#[test]
fn provider_tiers_require_both_catalog_and_adapter_support() {
    let mut route: ModelRoute =
        serde_json::from_value(serde_json::json!({"provider": "anthropic"})).unwrap();
    route.provider_model_ids = [("anthropic", "claude-opus-5-5".to_string())].into();
    let gateway = vec!["standard".into(), "fast".into()];
    let byok = gateway.clone();
    let supports = |provider, model, tier: &str| {
        CompletionProvider::supports_service_tier(provider, model, &route, tier, &gateway, &byok)
    };
    assert!(supports(
        CompletionProvider::Anthropic,
        "claude-opus-5-5",
        "fast"
    ));
    assert!(!supports(
        CompletionProvider::Anthropic,
        "claude-other",
        "fast"
    ));
    assert!(!supports(
        CompletionProvider::Claude,
        "claude-opus-5-5",
        "fast"
    ));
    assert!(supports(
        CompletionProvider::Claude,
        "claude-opus-5-5",
        "standard"
    ));
}

#[test]
fn tier_pricing_map_takes_precedence_over_legacy_scalars() {
    let mut pricing = serde_json::json!({
        "input": 1, "cacheRead": 0.1, "cacheWrite": {}, "output": 2,
        "longContext": null, "fastMultiplier": 1,
        "serviceTierMultipliers": { "standard": 1 }
    });
    let current: super::DirectApiPricing = serde_json::from_value(pricing.clone()).unwrap();
    assert!(!current.service_tier_multipliers.contains_key("fast"));

    pricing
        .as_object_mut()
        .unwrap()
        .remove("serviceTierMultipliers");
    let legacy: super::DirectApiPricing = serde_json::from_value(pricing).unwrap();
    assert_eq!(legacy.service_tier_multipliers.get("fast"), Some(&1.0));
}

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
fn legacy_origin_fallback_preserves_known_origins() {
    let original = rig::message::Origin::new("openai.responses", "openai", "old-model");
    let history = serde_json::from_value(serde_json::json!([
        {
            "role": "assistant", "origin": original, "contents": [{
                "type": "reasoning", "summary": "",
                "nativeItem": {"type": "reasoning", "id": "rs_1", "summary": []}
            }]
        },
        {"role": "assistant", "contents": [{"type": "text", "text": "legacy"}]}
    ]))
    .unwrap();
    let mut messages = deserialize_agent_history(history).unwrap();
    let selected = rig::message::Origin::new("openai.responses", "openai", "selected-model");
    super::assign_unidentified_legacy_history_origin(&mut messages, &selected);
    let Message::Assistant(first) = &messages[0] else {
        panic!("expected assistant")
    };
    let Message::Assistant(second) = &messages[1] else {
        panic!("expected assistant")
    };
    assert_eq!(first.origin.as_ref(), Some(&original));
    assert_eq!(second.origin.as_ref(), Some(&selected));
}

#[test]
fn deserializes_tool_history_into_rig_messages_with_matching_ids() {
    let history = vec![
        AgentHistoryMessage {
            role: AgentHistoryRole::Assistant,
            origin: None,
            contents: vec![AgentHistoryContent::ToolCall {
                call_id: "call_1".to_string(),
                name: "exec_command".to_string(),
                arguments: serde_json::json!({"cmd": "cat src/lib.rs"}),
                native_item: None,
            }],
        },
        AgentHistoryMessage {
            role: AgentHistoryRole::User,
            origin: None,
            contents: vec![AgentHistoryContent::ToolResult {
                id: "tool_call_1".to_string(),
                call_id: Some("call_1".to_string()),
                items: vec![AgentHistoryToolResultItem::Text {
                    text: "{\"ok\":true}".to_string(),
                }],
                is_error: false,
            }],
        },
    ];

    let messages = deserialize_agent_history(history).expect("messages");

    match &messages[0] {
        Message::Assistant(assistant) => match assistant.content.first() {
            Some(AssistantContent::ToolCall(tool_call)) => {
                assert_eq!(tool_call.id.wire(), "call_1");
                assert_eq!(
                    tool_call.id.provider().map(|id| id.as_str()),
                    Some("call_1")
                );
            }
            other => panic!("expected assistant tool call, got {other:?}"),
        },
        other => panic!("expected assistant message, got {other:?}"),
    }

    match &messages[1] {
        Message::User { content } => match content.iter().next() {
            Some(UserContent::ToolResult(tool_result)) => {
                assert_eq!(tool_result.call.wire(), "call_1");
                assert_eq!(tool_result.name, "exec_command");
                assert_eq!(
                    tool_result.call.provider().map(|id| id.as_str()),
                    Some("call_1")
                );
            }
            other => panic!("expected user tool result, got {other:?}"),
        },
        other => panic!("expected user message, got {other:?}"),
    }
}

#[test]
fn mints_one_identity_for_an_empty_tool_call_and_its_result() {
    let history = serde_json::from_value(serde_json::json!([
        {
            "role": "assistant",
            "contents": [{
                "type": "toolCall", "callId": "",
                "name": "exec_command", "arguments": {}
            }]
        },
        {
            "role": "user",
            "contents": [{
                "type": "toolResult", "id": "", "callId": "",
                "items": [{"type": "text", "text": "ok"}],
                "isError": false
            }]
        }
    ]))
    .unwrap();
    let messages = deserialize_agent_history(history).unwrap();
    let Message::Assistant(assistant) = &messages[0] else {
        panic!("expected assistant message");
    };
    let AssistantContent::ToolCall(call) = &assistant.content[0] else {
        panic!("expected tool call");
    };
    let Message::User { content } = &messages[1] else {
        panic!("expected user message");
    };
    let UserContent::ToolResult(result) = &content[0] else {
        panic!("expected tool result");
    };
    assert!(call.id.is_local());
    assert_eq!(call.id, result.call);
    assert_eq!(call.function.name, result.name);
}

#[test]
fn rejects_orphaned_tool_results_before_provider_replay() {
    let history = vec![AgentHistoryMessage {
        role: AgentHistoryRole::User,
        origin: None,
        contents: vec![AgentHistoryContent::ToolResult {
            id: "missing-call".to_string(),
            call_id: None,
            items: vec![AgentHistoryToolResultItem::Text {
                text: "output".to_string(),
            }],
            is_error: false,
        }],
    }];
    let error = deserialize_agent_history(history).unwrap_err();
    assert!(error.to_string().contains("no matching call: missing-call"));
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

#[test]
fn canonical_service_tier_wins_over_legacy_fast_mode() {
    let handoff: super::ProviderHandoff = serde_json::from_value(serde_json::json!({
        "completionProvider": "spikonado", "selectedModel": "model",
        "reasoningEffort": "high", "serviceTier": "ultrafast", "fastMode": true
    }))
    .unwrap();
    assert_eq!(handoff.service_tier, "ultrafast");
    let run: super::RunSnapshot = serde_json::from_value(serde_json::json!({
        "_id": "run", "threadId": "thread", "userId": "user", "repositoryKey": "repo",
        "selectedModel": "model", "completionProvider": "spikonado", "reasoningEffort": "high", "startedAt": 1.0,
        "serviceTier": "standard", "fastMode": true
    }))
    .unwrap();
    assert_eq!(run.service_tier, "standard");
}

#[test]
fn context_handoff_budget_preserves_the_released_wire_field() {
    let budget: super::ContextBudget = serde_json::from_value(serde_json::json!({
        "contextWindowTokens": 272000.0,
        "autoCompactTokenLimit": 258000.0
    }))
    .expect("released context budget");

    assert_eq!(budget.auto_handoff_token_limit, 258000);
    assert_eq!(
        serde_json::to_value(budget).expect("serialized context budget"),
        serde_json::json!({
            "contextWindowTokens": 272000,
            "autoCompactTokenLimit": 258000
        })
    );
}

#[test]
fn deserializes_url_images_from_convex_history() {
    let image_json = serde_json::json!({
        "data": { "type": "url", "value": "https://example.com/robot.png" },
        "media_type": "png"
    })
    .to_string();
    let history = vec![AgentHistoryMessage {
        role: AgentHistoryRole::User,
        origin: None,
        contents: vec![AgentHistoryContent::Image { image_json }],
    }];

    let messages = deserialize_agent_history(history).expect("messages");
    let Message::User { content } = &messages[0] else {
        panic!("expected user message");
    };
    let Some(UserContent::Image(image)) = content.iter().next() else {
        panic!("expected user image");
    };
    assert_eq!(
        image.data,
        DocumentSourceKind::Url("https://example.com/robot.png".to_string())
    );
    assert_eq!(image.media_type, Some(ImageMediaType::PNG));
}
