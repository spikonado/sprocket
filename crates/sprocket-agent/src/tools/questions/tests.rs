use std::sync::atomic::{AtomicBool, Ordering};

use futures::future::BoxFuture;

use super::*;
use crate::services::{
    IntegrationCli, IntegrationMcpServer, IntegrationMcpTool, IntegrationTools, JsonObject,
    SearchResults, ServiceTool, ToolDescription, ToolPolicy,
};

fn snapshot(question_id: &str, status: &str) -> QuestionSnapshot {
    QuestionSnapshot {
        question_id: question_id.to_string(),
        status: status.to_string(),
        answer: (status == "answered").then(|| QuestionAnswer {
            option_id: Some("safe".to_string()),
            ..QuestionAnswer::default()
        }),
        detail: None,
    }
}

#[test]
fn question_parameters_expose_optional_expiry_and_bounded_waits() {
    let ask = ask_question_parameters(270_000);
    assert_eq!(ask["required"], json!(["question", "options"]));
    assert_eq!(ask["additionalProperties"], false);
    assert!(ask["properties"]["question"].get("description").is_none());
    assert_eq!(ask["properties"]["options"]["minItems"], 1);
    assert_eq!(ask["properties"]["options"]["maxItems"], 4);
    assert_eq!(
        ask["properties"]["options"]["description"],
        "Answer options. A \"Let me (the agent) decide\" option is added automatically."
    );
    let option = &ask["$defs"]["AskQuestionOption"];
    assert_eq!(option["additionalProperties"], false);
    assert!(option["properties"]["label"].get("description").is_none());
    assert_eq!(option["properties"]["id"]["maxLength"], 20);
    let yield_ms = &ask["properties"]["yieldTimeMs"];
    assert_eq!(yield_ms["default"], 10_000);
    assert_eq!(yield_ms["minimum"], 0);
    assert_eq!(yield_ms["maximum"], 270_000);
    let timeout = &ask["properties"]["timeoutMs"];
    assert_eq!(timeout["type"], json!(["integer", "null"]));
    assert_eq!(timeout["minimum"], 0);
    assert!(timeout.get("default").is_none());
    assert!(timeout.get("maximum").is_none());
    let poll_schema = poll_question_parameters(270_000);
    assert_eq!(poll_schema["required"], json!(["questionId"]));
    assert_eq!(poll_schema["properties"]["yieldTimeMs"]["default"], 10_000);
    assert_eq!(
        poll_schema["properties"]["yieldTimeMs"]["anyOf"],
        json!([
            { "type": "integer", "enum": [0] },
            { "type": "integer", "minimum": 10_000, "maximum": 270_000 }
        ])
    );
}

#[test]
fn commands_and_questions_advertise_the_same_wait_policy() {
    use super::super::commands::{
        control_command_parameters, exec_command_parameters, poll_command_parameters,
    };

    let ask_wait = ask_question_parameters(270_000)["properties"]["yieldTimeMs"].clone();
    for schema in [
        exec_command_parameters(270_000),
        control_command_parameters(270_000),
    ] {
        assert_eq!(schema["properties"]["yieldTimeMs"], ask_wait);
    }

    let mut command_wait = poll_command_parameters(270_000)["properties"]["yieldTimeMs"].clone();
    let mut question_wait = poll_question_parameters(270_000)["properties"]["yieldTimeMs"].clone();
    command_wait.as_object_mut().unwrap().remove("description");
    question_wait.as_object_mut().unwrap().remove("description");
    assert_eq!(command_wait, question_wait);
}

#[tokio::test]
async fn question_results_return_status_and_answer_with_ids_only_on_creation() {
    for status in ["pending", "answered", "timedOut", "skipped"] {
        let mut observed = snapshot("q1", status);
        if let Some(answer) = &mut observed.answer {
            answer.option_id = Some("connected".to_string());
        }
        let result = question_result_from_snapshot(&observed, None, &[])
            .await
            .unwrap();
        let mut expected = json!({ "status": status });
        if status == "answered" {
            expected["answer"] = json!({"optionId": "connected"});
        }
        assert_eq!(result, expected);
        let creation = question_creation_result(result.clone(), "q1", 10_000);
        expected["questionId"] = json!("q1");
        assert_eq!(creation, expected);
        expected.as_object_mut().unwrap().remove("answer");
        assert_eq!(question_creation_result(result, "q1", 0), expected);
    }
}

#[tokio::test]
async fn cancelled_questions_fail_the_poll_as_an_ordinary_tool_error() {
    let error = question_result_from_snapshot(&snapshot("q1", "cancelled"), None, &[])
        .await
        .unwrap_err();
    assert_eq!(error.kind(), rig::tool::ToolErrorKind::Other);
}

struct IntegrationAccessStub {
    expected_request: serde_json::Value,
    fail_next: AtomicBool,
}

impl ServiceHub for IntegrationAccessStub {
    fn search<'a>(&'a self, _: &'a str) -> BoxFuture<'a, SearchResults> {
        unreachable!()
    }

    fn integration_tools<'a>(
        &'a self,
        _: &'a str,
    ) -> BoxFuture<'a, anyhow::Result<IntegrationTools>> {
        unreachable!()
    }

    fn describe_tool<'a>(&'a self, _: &'a str) -> BoxFuture<'a, anyhow::Result<ToolDescription>> {
        unreachable!()
    }

    fn tool<'a>(&'a self, _: &'a str) -> BoxFuture<'a, anyhow::Result<ServiceTool>> {
        unreachable!()
    }

    fn call<'a>(
        &'a self,
        _: &'a str,
        _: JsonObject,
    ) -> BoxFuture<'a, anyhow::Result<serde_json::Value>> {
        unreachable!()
    }

    fn save_policy<'a>(&'a self, _: &'a str, _: ToolPolicy) -> BoxFuture<'a, anyhow::Result<()>> {
        unreachable!()
    }

    fn integration_name(&self, _: &str) -> Option<String> {
        unreachable!()
    }

    fn integration_access<'a>(
        &'a self,
        request: &'a IntegrationRequest,
    ) -> BoxFuture<'a, anyhow::Result<IntegrationAccess>> {
        Box::pin(async move {
            assert_eq!(json!(request), self.expected_request);
            anyhow::ensure!(!self.fail_next.swap(false, Ordering::Relaxed), "not ready");
            Ok(IntegrationAccess {
                integration: "verified".to_string(),
                clis: vec![IntegrationCli {
                    command: "vercel".to_string(),
                }],
                mcp_servers: vec![IntegrationMcpServer {
                    integration: "vercel-mcp".to_string(),
                    name: "Vercel MCP".to_string(),
                    tools: vec![IntegrationMcpTool {
                        path: "vercel-mcp/list_projects".to_string(),
                        description: "List projects".to_string(),
                        policy: ToolPolicy::Enabled,
                    }],
                }],
                skill_integrations: vec!["vercel".to_string(), "vercel-mcp".to_string()],
            })
        })
    }
}

fn connected_snapshot(connector: serde_json::Value) -> QuestionSnapshot {
    serde_json::from_value(json!({
        "questionId": "q1",
        "status": "answered",
        "answer": { "optionId": "connected" },
        "detail": { "type": "connector", "connector": connector }
    }))
    .unwrap()
}

#[tokio::test]
async fn connected_questions_report_verified_access_and_component_skills() {
    let skills: Vec<_> = [
        ("deploying", Some("vercel"), false),
        ("vercel-debugging", Some("vercel-mcp"), false),
        ("private-deployment", Some("vercel"), true),
        ("bundle-only", Some("vercel-bundle"), false),
        ("agent-browser", None, false),
    ]
    .into_iter()
    .map(|(name, connector, disabled)| WorkspaceSkill {
        name: name.to_string(),
        description: format!("Use {name}"),
        requires_integration: connector.map(str::to_string),
        disable_model_invocation: disabled,
        source: sprocket_workspace::SkillSource::BuiltIn { contents: "" },
    })
    .collect();
    let snapshot = connected_snapshot(json!({ "type": "known", "id": "vercel-bundle" }));
    let hub = IntegrationAccessStub {
        expected_request: json!("vercel-bundle"),
        fail_next: AtomicBool::new(false),
    };
    let expected_skills = json!([
        { "name": "deploying", "description": "Use deploying" },
        { "name": "vercel-debugging", "description": "Use vercel-debugging" }
    ]);
    let result = question_result_from_snapshot(&snapshot, Some(&hub), &skills)
        .await
        .unwrap();
    assert_eq!(result["answer"]["optionId"], "connected");
    assert_eq!(result["access"]["integration"], "verified");
    assert_eq!(result["access"]["clis"][0]["command"], "vercel");
    assert_eq!(
        result["access"]["mcpServers"][0]["tools"][0]["path"],
        "vercel-mcp/list_projects"
    );
    assert_eq!(result["skills"], expected_skills);
}

#[tokio::test]
async fn custom_connector_verification_failure_explains_how_to_retry() {
    let connector =
        json!({ "name": "Local", "type": "stdio", "command": "mcp", "args": [], "env": [] });
    let hub = IntegrationAccessStub {
        expected_request: connector.clone(),
        fail_next: AtomicBool::new(true),
    };
    let answered = connected_snapshot(connector);
    let error = question_result_from_snapshot(&answered, Some(&hub), &[])
        .await
        .unwrap_err();
    let message = error.to_string();
    assert!(message.contains("not ready"), "{message}");
    assert!(
        message.contains("poll_question and questionId 'q1'"),
        "{message}"
    );

    let retried = question_result_from_snapshot(&answered, Some(&hub), &[])
        .await
        .unwrap();
    assert_eq!(retried["answer"]["optionId"], "connected");
    assert_eq!(retried["access"]["integration"], "verified");
}

#[tokio::test(start_paused = true)]
async fn pending_zero_polls_are_atomic_per_question_and_rejections_do_not_reset_them() {
    let polls = QuestionPolls::default();
    let concurrent_polls = polls.clone();
    let fetch = || async { Ok(snapshot("q1", "pending")) };
    let (first, second) = tokio::join!(
        polls.fetch_with_cooldown("q1", fetch),
        concurrent_polls.fetch_with_cooldown("q1", fetch),
    );
    assert!(first.is_ok());
    assert_eq!(
        second.unwrap_err().to_string(),
        "Question is still awaiting an answer. Check again after 10s or use a higher `yieldTimeMs`."
    );
    assert!(
        polls
            .fetch_with_cooldown("q2", || async { Ok(snapshot("q2", "pending")) })
            .await
            .is_ok()
    );
    tokio::time::advance(Duration::from_millis(9_001)).await;
    assert_eq!(
        polls
            .fetch_with_cooldown("q1", fetch)
            .await
            .unwrap_err()
            .to_string(),
        "Question is still awaiting an answer. Check again after 1s or use a higher `yieldTimeMs`."
    );
    tokio::time::advance(Duration::from_millis(999)).await;
    assert!(polls.fetch_with_cooldown("q1", fetch).await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn terminal_and_failed_reads_do_not_change_pending_poll_timestamp() {
    let polls = QuestionPolls::default();
    polls
        .fetch_with_cooldown("q1", || async { Ok(snapshot("q1", "pending")) })
        .await
        .unwrap();
    tokio::time::advance(Duration::from_secs(9)).await;
    for status in ["answered", "timedOut"] {
        for _ in 0..2 {
            let result = polls
                .fetch_with_cooldown("q1", || async { Ok(snapshot("q1", status)) })
                .await
                .unwrap();
            assert_eq!(result.status, status);
        }
    }
    assert!(
        polls
            .fetch_with_cooldown("q1", || async { Err(tool_failure("query failed")) })
            .await
            .is_err()
    );
    tokio::time::advance(Duration::from_secs(1)).await;
    assert!(
        polls
            .fetch_with_cooldown("q1", || async { Ok(snapshot("q1", "pending")) })
            .await
            .is_ok()
    );
}

#[tokio::test(start_paused = true)]
async fn contending_zero_poll_rechecks_terminal_state() {
    let polls = QuestionPolls::default();
    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    let first_polls = polls.clone();
    let first = tokio::spawn(async move {
        first_polls
            .fetch_with_cooldown("q1", || async {
                started_tx.send(()).unwrap();
                release_rx.await.unwrap();
                Ok(snapshot("q1", "pending"))
            })
            .await
    });
    started_rx.await.unwrap();
    let second = tokio::spawn(async move {
        polls
            .fetch_with_cooldown("q1", || async { Ok(snapshot("q1", "answered")) })
            .await
    });
    tokio::task::yield_now().await;
    release_tx.send(()).unwrap();
    first.await.unwrap().unwrap();
    let result = second.await.unwrap().unwrap();
    assert_eq!(result.answer.unwrap().option_id.as_deref(), Some("safe"));
}

#[tokio::test(start_paused = true)]
async fn pending_updates_keep_waiting_until_answer() {
    let initial = snapshot("q1", "pending");
    let (tx, mut rx) = futures::channel::mpsc::unbounded();
    let wait = wait_for_question_updates(
        &mut rx,
        &initial,
        Some(Instant::now() + Duration::from_secs(10)),
        || async {
            panic!("answer should end wait before deadline");
        },
    );
    tokio::pin!(wait);
    tx.unbounded_send(Ok(Some(initial.clone()))).unwrap();
    tokio::select! {
        result = &mut wait => panic!("pending update ended wait: {result:?}"),
        _ = tokio::task::yield_now() => {}
    }
    tokio::time::advance(Duration::from_secs(2)).await;
    tx.unbounded_send(Ok(Some(snapshot("q1", "answered"))))
        .unwrap();
    let answer = wait.await.unwrap().answer.unwrap();
    assert_eq!(answer.option_id.as_deref(), Some("safe"));
}

#[tokio::test(start_paused = true)]
async fn wait_deadline_performs_an_authoritative_read() {
    let initial = snapshot("q1", "pending");
    for status in ["pending", "answered", "timedOut"] {
        let mut updates = futures::stream::pending();
        let result = wait_for_question_updates(
            &mut updates,
            &initial,
            Some(Instant::now() + Duration::from_millis(5)),
            || async { Ok(snapshot("q1", status)) },
        )
        .await
        .unwrap();
        assert_eq!(result.status, status);
    }
}
