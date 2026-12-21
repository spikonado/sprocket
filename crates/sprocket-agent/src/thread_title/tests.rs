use serde_json::json;
use sprocket_transcript::TranscriptPart;

use super::conversation_text;

fn part(number: u32, body: serde_json::Value) -> TranscriptPart {
    let mut value = json!({
        "number": number,
        "sourceKey": format!("part-{number}"),
        "runId": "run",
    });
    value
        .as_object_mut()
        .unwrap()
        .extend(body.as_object().unwrap().clone());
    serde_json::from_value(value).unwrap()
}

#[test]
fn conversation_keeps_visible_prompts_and_assistant_text_only() {
    let parts = [
        part(
            0,
            json!({ "kind": "prompt", "prompt": { "text": "# Workspace instructions", "imageUploads": [], "hidden": "instructions" } }),
        ),
        part(
            1,
            json!({ "kind": "prompt", "prompt": { "text": "Build a robot", "imageUploads": [] } }),
        ),
        part(
            2,
            json!({ "kind": "completion", "completion": { "items": [
            { "type": "text", "text": "The robot uses two motors." },
            { "type": "reasoning", "text": "Choosing motors" },
            { "type": "tool-call", "callId": "call", "name": "exec_cmd", "input": { "cmd": "secret" } },
        ] } }),
        ),
        part(
            3,
            json!({ "kind": "tool", "tool": { "callId": "call", "name": "exec_cmd", "output": "Tool output", "status": "completed" } }),
        ),
        part(
            4,
            json!({ "kind": "prompt", "prompt": { "text": "Add obstacle avoidance", "imageUploads": [] } }),
        ),
    ];

    assert_eq!(
        conversation_text(&parts).unwrap(),
        "User:\nBuild a robot\n\nAssistant:\nThe robot uses two motors.\n\nAssistant reasoning:\nChoosing motors\n\nUser:\nAdd obstacle avoidance"
    );
}
