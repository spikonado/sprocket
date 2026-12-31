use super::*;

#[test]
fn text_and_reasoning_record_start_once_and_update_end() {
    let mut parts = LiveAssistantParts::default();
    parts.apply_text_delta("text", "t".into(), "Hello", Some("turn".into()), 10);
    parts.apply_text_delta("text", "t".into(), "!", Some("turn".into()), 25);
    parts.apply_text_delta("reasoning", "r".into(), "think", Some("turn".into()), 11);
    parts.apply_text_delta("reasoning", "r".into(), " more", Some("turn".into()), 40);

    assert_eq!(
        parts.parts,
        vec![
            LiveAssistantPart::Text {
                id: "t".into(),
                text: "Hello!".into(),
                started_at: Some(10),
                completed_at: Some(25),
                turn_id: Some("turn".into()),
            },
            LiveAssistantPart::Reasoning {
                id: "r".into(),
                text: "think more".into(),
                started_at: Some(11),
                completed_at: Some(40),
                turn_id: Some("turn".into()),
            }
        ]
    );
    assert_eq!(
        serde_json::to_value(&parts.parts).unwrap()[0]["startedAt"],
        serde_json::json!(10)
    );
}

#[test]
fn tool_replacement_keeps_the_original_start() {
    let mut parts = LiveAssistantParts::default();
    parts.apply_tool_call(
        Some("p1".into()),
        "c1".into(),
        "exec_command".into(),
        serde_json::json!({"cmd": "echo"}),
        Some("turn".into()),
        50,
    );
    parts.apply_tool_call(
        Some("p1".into()),
        "c1".into(),
        "exec_command".into(),
        serde_json::json!({"cmd": "ls"}),
        Some("turn".into()),
        80,
    );

    assert_eq!(
        parts.parts,
        vec![LiveAssistantPart::ToolCall {
            part_id: Some("p1".into()),
            call_id: "c1".into(),
            name: "exec_command".into(),
            input: serde_json::json!({"cmd": "ls"}),
            started_at: Some(50),
            completed_at: Some(80),
            turn_id: Some("turn".into()),
        }]
    );
}

#[test]
fn completed_reasoning_keeps_delta_start_and_sets_end() {
    let mut parts = LiveAssistantParts::default();
    parts.apply_text_delta("reasoning", "s:c".into(), "partial", Some("s".into()), 10);
    parts.apply_completed_reasoning("s:c".into(), "done".into(), Some("s".into()), 50);

    assert_eq!(
        parts.parts,
        vec![LiveAssistantPart::Reasoning {
            id: "s:c".into(),
            text: "done".into(),
            started_at: Some(10),
            completed_at: Some(50),
            turn_id: Some("s".into()),
        }]
    );
}

#[test]
fn empty_completed_reasoning_sets_start_and_end() {
    let mut parts = LiveAssistantParts::default();
    parts.apply_completed_reasoning("s:c".into(), String::new(), Some("s".into()), 70);

    assert_eq!(
        parts.parts,
        vec![LiveAssistantPart::Reasoning {
            id: "s:c".into(),
            text: String::new(),
            started_at: Some(70),
            completed_at: Some(70),
            turn_id: Some("s".into()),
        }]
    );
}

#[test]
fn completed_reasoning_appends_when_indexed_slot_is_not_reasoning() {
    let mut parts = LiveAssistantParts::default();
    parts.apply_text_delta("reasoning", "s:c".into(), "stale", Some("s".into()), 10);
    parts.parts[0] = LiveAssistantPart::ToolCall {
        part_id: Some("p1".into()),
        call_id: "c1".into(),
        name: "exec_command".into(),
        input: serde_json::json!({"cmd": "pwd"}),
        started_at: Some(10),
        completed_at: Some(10),
        turn_id: Some("s".into()),
    };
    parts.apply_completed_reasoning("s:c".into(), "late".into(), Some("s".into()), 90);
    parts.apply_completed_reasoning("s:c".into(), "late again".into(), Some("s".into()), 95);

    assert_eq!(
        parts.parts,
        vec![
            LiveAssistantPart::ToolCall {
                part_id: Some("p1".into()),
                call_id: "c1".into(),
                name: "exec_command".into(),
                input: serde_json::json!({"cmd": "pwd"}),
                started_at: Some(10),
                completed_at: Some(10),
                turn_id: Some("s".into()),
            },
            LiveAssistantPart::Reasoning {
                id: "s:c".into(),
                text: "late again".into(),
                started_at: Some(90),
                completed_at: Some(95),
                turn_id: Some("s".into()),
            }
        ]
    );
}
