use serde_json::json;

use super::*;

fn display(name: &str, input: Value, output: Option<Value>) -> ToolDisplay {
    ToolDisplayInput::new(name, &input, output.as_ref(), ToolStatus::Completed).display(None)
}

fn shortened(mut display: ToolDisplay) -> (ToolDisplay, bool) {
    let has_more = display.shorten();
    (display, has_more)
}

#[test]
fn multi_target_polls_keep_labels_commands_and_errors() {
    for (name, input, output, summaries) in [
        (
            "poll_cmd",
            json!({"sessionIds": ["7", "missing"]}),
            Some(json!([
                {"sessionId":"7", "command":"bun run build", "workdir":"/repo"},
                {"sessionId":"missing", "error":"Unknown session."}
            ])),
            vec!["bun run build", "Session missing"],
        ),
        (
            "poll_subagent",
            json!({"threads":[{"threadId":"a"},{"threadId":"b","cursor":"3"}]}),
            None,
            vec!["a", "b"],
        ),
        (
            "poll_pr",
            json!({"pullRequests":[{"repository":"github.com/acme/repo","number":7}]}),
            None,
            vec!["github.com/acme/repo#7"],
        ),
    ] {
        let targets = polled_targets(name, &input, output.as_ref(), ToolStatus::Completed).unwrap();
        let displays: Vec<_> = targets.iter().map(|input| input.display(None)).collect();
        assert_eq!(
            displays
                .iter()
                .map(|display| display.summary.as_str())
                .collect::<Vec<_>>(),
            summaries
        );
        if name == "poll_cmd" {
            assert_eq!(
                serde_json::to_value(&displays[0].commands).unwrap(),
                json!([{"start":0,"text":"bun run build"}])
            );
            assert_eq!(displays[1].status, ToolStatus::Failed);
            assert_eq!(displays[1].error.as_deref(), Some("Unknown session."));
        }
    }
    assert!(
        polled_targets(
            "poll_cmd",
            &json!({"sessionId":"7"}),
            None,
            ToolStatus::Completed
        )
        .is_none()
    );
}

#[test]
fn polls_list_each_target_with_its_outcome() {
    let input = json!({
        "commands": [{"sessionId": "s1"}],
        "subagents": [{"threadId": "child"}],
        "pullRequests": [{"repository": "github.com/acme/repo", "number": 7}],
        "questions": [{"questionId": "q1"}],
    });
    let output = json!({
        "commands": [{"sessionId": "s1", "command": "bun test", "title": "Run tests", "running": false, "exitCode": 1, "error": "failed to save command result"}],
        "subagents": [{"threadId": "child", "title": "Review PR", "status": "running"}],
        "pullRequests": [{"repository": "github.com/acme/repo", "number": 7, "changes": ["newComments", "checksFinished"], "checks": {"passed": 2, "failed": [{"name": "clippy"}], "pending": []}, "newComments": [{}, {}], "moreNewComments": 13}],
        "questions": [{"questionId": "q1", "error": "Question not found."}],
    });
    let mut commands = SessionCommands::new(PathBuf::new());
    let target =
        |kind, summary: &str, state, outcome: &str, detail: Option<&str>| PollTargetDisplay {
            kind,
            summary: summary.into(),
            state,
            outcome: Some(outcome.into()),
            detail: detail.map(Into::into),
            command: (kind == PollTargetKind::Command).then(|| "bun test".into()),
            url: (kind == PollTargetKind::PullRequest)
                .then(|| "https://github.com/acme/repo/pull/7".into()),
        };

    let waiting = ToolDisplayInput::new("poll", &input, None, ToolStatus::Running)
        .poll_display(&mut commands);
    assert_eq!(waiting.label.as_deref(), Some("Waiting on"));
    assert_eq!(waiting.summary, "Session s1, child, repo#7, Question");
    assert!(
        waiting
            .targets
            .iter()
            .all(|target| target.state == PollTargetState::Waiting && target.outcome.is_none())
    );

    let done = ToolDisplayInput::new("poll", &input, Some(&output), ToolStatus::Completed)
        .poll_display(&mut commands);
    assert_eq!(done.label.as_deref(), Some("Waited on"));
    assert_eq!(
        done.targets,
        [
            target(
                PollTargetKind::Command,
                "Run tests",
                PollTargetState::Failed,
                "exited 1",
                Some("failed to save command result")
            ),
            target(
                PollTargetKind::Subagent,
                "Review PR",
                PollTargetState::Unchanged,
                "still working",
                None
            ),
            target(
                PollTargetKind::PullRequest,
                "repo#7",
                PollTargetState::Failed,
                "checks failed, 15 new comments",
                Some("Failed: clippy")
            ),
            target(
                PollTargetKind::Question,
                "Question",
                PollTargetState::Failed,
                "couldn't poll",
                Some("Question not found.")
            ),
        ]
    );
}

#[test]
fn tool_labels_and_summaries() {
    for (name, input, expected_label, expected_summary) in [
        (
            "spawn_subagent",
            json!({"prompt": "Review code", "serviceTier": "priority"}),
            Some("Delegated Tasks"),
            "Review code",
        ),
        (
            "control_subagent",
            json!({"action": "send", "prompt": "Continue", "fast": true}),
            Some("Controlled Subagents"),
            "Continue",
        ),
        (
            "download_threads",
            json!({"threadIds": ["child", "sibling"]}),
            Some("Downloaded Threads"),
            "child, sibling",
        ),
        (
            "card_checkout",
            json!({"amount": "23.06", "currency": "usd"}),
            Some("Card Checkout"),
            "Paying 23.06 USD",
        ),
        (
            "report_order",
            json!({"outcome": "failed"}),
            Some("Recorded Order"),
            "Recorded failed payment",
        ),
        (
            "report_order",
            json!({"orderNumber": "42"}),
            Some("Recorded Order"),
            "Recorded order 42",
        ),
        (
            "link_prs",
            json!({"pullRequests": [
                {"repository": "github.com/acme/widgets", "number": 7},
                {"repository": "github.com/acme/gadgets", "number": 12}
            ]}),
            Some("Linked PRs"),
            "github.com/acme/widgets#7, github.com/acme/gadgets#12",
        ),
        (
            "lookup_parts",
            json!({"parts": [{"part": "C123"}, {"part": "C456"}]}),
            Some("Checked Parts"),
            "C123, C456",
        ),
        (
            "future_tool",
            json!({"private": "input"}),
            Some("Future Tool"),
            "Future Tool",
        ),
        (
            "service_describe",
            json!({"server": "linear"}),
            Some("Listed Tools"),
            "",
        ),
        (
            "service_tool_describe",
            json!({"paths": ["linear/search", "linear/create_issue"]}),
            Some("Read Tool Schemas"),
            "search, create_issue",
        ),
        (
            "service_describe",
            json!({"paths": ["linear/search", "linear/create_issue"]}),
            Some("Read Tool Schemas"),
            "search, create_issue",
        ),
        (
            "request_integration",
            json!({"integration": "github"}),
            Some("Requested Integration"),
            "",
        ),
        (
            "request_integration",
            json!({"integration": {"type": "http", "name": "Local issues", "url": "http://localhost/mcp"}}),
            Some("Requested Integration"),
            "Local issues",
        ),
        (
            "request_connector",
            json!({"connector": "github"}),
            Some("Requested Integration"),
            "",
        ),
        (
            "request_connector",
            json!({"connector": {"type": "http", "name": "Local issues", "url": "http://localhost/mcp"}}),
            Some("Requested Integration"),
            "Local issues",
        ),
    ] {
        let actual = display(name, input, None);
        assert_eq!(actual.label.as_deref(), expected_label, "{name}");
        assert_eq!(actual.summary, expected_summary, "{name}");
    }
}

#[test]
fn subagent_summary_shows_task_with_returned_settings() {
    for settings in [json!({"serviceTier": "ultrafast"}), json!({"fast": false})] {
        assert_eq!(
            display(
                "control_subagent",
                json!({"action": "send", "prompt": "Continue"}),
                Some(json!({"settings": settings}))
            )
            .summary,
            "Continue"
        );
    }
    assert_eq!(
        display(
            "spawn_subagent",
            json!({"prompt": "Review", "serviceTier": "priority", "fast": true}),
            Some(json!({"settings": {"serviceTier": "standard"}}))
        )
        .summary,
        "Review"
    );
}

#[test]
fn results_supply_display_details() {
    for (name, input, output, expected) in [
        ("list_artifacts", json!({}), json!([{}]), "1 artifact"),
        (
            "list_artifacts",
            json!({}),
            json!({"artifacts": [{}, {}]}),
            "2 artifacts",
        ),
        (
            "list_artifacts",
            json!({}),
            json!({"artifacts": []}),
            "0 artifacts",
        ),
        (
            "bind_artifact",
            json!({"artifactId": "id"}),
            json!({"localPath": "/repo/notes.md", "title": "Notes"}),
            "/repo/notes.md",
        ),
        (
            "save_artifact",
            json!({"path": "chosen.md"}),
            json!({"path": "other.md"}),
            "chosen.md",
        ),
        (
            "web_search",
            json!({"query": "React"}),
            json!({"results": [{}]}),
            "React (1 result)",
        ),
        (
            "web_search",
            json!({"query": "React"}),
            json!({"results": [{}, {}]}),
            "React (2 results)",
        ),
    ] {
        assert_eq!(
            display(name, input, Some(output)).summary,
            expected,
            "{name}"
        );
    }
}

#[test]
fn patches_preserve_destination_paths_and_order() {
    let patch = "*** Begin Patch\n*** Update File: a.ts\n*** Move to: renamed.ts\n*** Copy File: b.ts\n*** Copy to: copied.ts\n*** Delete File: old.ts\n*** Add File: copied.ts\n*** End Patch";
    let actual = display("apply_patch", json!({"patch": patch}), None);
    assert_eq!(actual.label, None);
    assert_eq!(actual.summary, "renamed.ts\ncopied.ts\nold.ts");
    let (preview, has_more) = shortened(actual);
    assert_eq!(preview.summary, "renamed.ts");
    assert!(has_more);

    let diff = "diff --git a/a.ts b/a.ts\ndiff --git \"a/my file.ts\" \"b/my file.ts\"";
    assert_eq!(
        display("apply_patch", json!({"patch": diff}), None).summary,
        "a.ts\nmy file.ts"
    );
    assert_eq!(
        display(
            "apply_patch",
            json!({"patch": patch}),
            Some(json!({"changes": [{"path": "actual.ts"}, {"path": "actual.ts"}]}))
        )
        .summary,
        "actual.ts"
    );
}

#[test]
fn command_aliases_and_fallbacks() {
    for name in ["exec_cmd", "exec_command"] {
        for (workdir, expected) in [
            (".", "bun run build"),
            (" \t ", "bun run build"),
            ("/repo", "bun run build (cwd /repo)"),
        ] {
            let actual = display(
                name,
                json!({"cmd": "bun run build", "workdir": workdir}),
                None,
            );
            assert_eq!(actual.label, None);
            assert_eq!(actual.summary, expected);
            assert_eq!(
                serde_json::to_value(&actual.commands).unwrap(),
                json!([{"start":0,"text":"bun run build"}])
            );
        }
    }
    for name in [
        "poll_cmd",
        "poll_command",
        "write_stdin",
        "control_cmd",
        "control_command",
    ] {
        let input = json!({"sessionId": "7", "action": "terminate"});
        let tool = ToolDisplayInput::new(name, &input, None, ToolStatus::Completed);
        let session = SessionCommand {
            command: "bun run build".into(),
            title: Some("Run the build".into()),
        };
        let known = tool.display(Some(&session));
        assert_eq!(known.title.as_deref(), Some("Run the build"));
        assert_eq!(known.summary, "bun run build");
        assert_eq!(
            serde_json::to_value(&known.commands).unwrap(),
            json!([{"start":0,"text":"bun run build"}])
        );
        assert_eq!(
            tool.display(None).summary,
            if name.starts_with("control") {
                "Terminate Session 7"
            } else {
                "Session 7"
            }
        );
        assert_eq!(tool.display(None).label, None);
    }
    assert_eq!(
        display(
            "control_cmd",
            json!({"sessionId": "7", "action": "write"}),
            None
        )
        .summary,
        "Write to Session 7"
    );
    assert_eq!(
        display("poll_cmd", json!({}), None).summary,
        "Command session"
    );
}

#[test]
fn session_command_comes_from_local_history() {
    let directory = tempfile::tempdir().unwrap();
    let sessions = directory.path().join("command-logs/sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let id = uuid::Uuid::new_v4();
    std::fs::write(
        sessions.join(format!("{id}.json")),
        br#"{"command":"bun run build","result":{"output":"private"}}"#,
    )
    .unwrap();
    let input = json!({"sessionId": id});
    let output = json!({"command": "older output command"});
    let mut commands = SessionCommands::new(directory.path().to_owned());
    for name in [
        "poll_cmd",
        "control_cmd",
        "poll_command",
        "control_command",
        "write_stdin",
    ] {
        let tool = ToolDisplayInput::new(name, &input, Some(&output), ToolStatus::Completed);
        let command = commands.get(tool.session_id().unwrap());
        assert_eq!(tool.display(command).summary, "bun run build");
    }
    let missing = json!({"sessionId": uuid::Uuid::new_v4()});
    let tool = ToolDisplayInput::new("poll_cmd", &missing, Some(&output), ToolStatus::Completed);
    assert_eq!(commands.get(tool.session_id().unwrap()), None);
    assert_eq!(commands.get("not-a-uuid"), None);
    assert_eq!(tool.display(None).summary, "older output command");
}

#[test]
fn errors_preserve_failure_kind_and_text() {
    let input = json!({"path": "file"});
    for (status, output, expected_status, expected_error) in [
        (ToolStatus::Running, None, ToolStatus::Running, None),
        (ToolStatus::Completed, None, ToolStatus::Completed, None),
        (
            ToolStatus::Completed,
            Some(json!({"status": "failed", "error": "Tool failed"})),
            ToolStatus::Failed,
            Some("Tool failed"),
        ),
        (
            ToolStatus::Completed,
            Some(json!({"status": "cancelled", "error": "Cancelled by user"})),
            ToolStatus::Cancelled,
            Some("Cancelled by user"),
        ),
        (
            ToolStatus::Failed,
            Some(json!({"error": "Output error"})),
            ToolStatus::Failed,
            Some("Output error"),
        ),
        (
            ToolStatus::Failed,
            None,
            ToolStatus::Failed,
            Some("Executor job failed."),
        ),
        (
            ToolStatus::Cancelled,
            None,
            ToolStatus::Cancelled,
            Some("Tool stopped before completion."),
        ),
    ] {
        let actual =
            ToolDisplayInput::new("parse_file", &input, output.as_ref(), status).display(None);
        assert_eq!(actual.status, expected_status);
        assert_eq!(actual.error.as_deref(), expected_error);
    }
}

#[test]
fn saved_tool_actions_are_display_only() {
    let actual = display(
        "parse_file",
        json!({"path": "design.pdf"}),
        Some(json!({
            "outputType": "text",
            "path": "/cache/copy.md",
            "source": {"path": "/repo/docs/design.pdf"},
            "preview": "private file contents"
        })),
    );
    assert_eq!(
        serde_json::to_value(actual).unwrap(),
        json!({"label": "Parsed File", "summary": "design.pdf", "status": "completed", "action": {"kind": "openFile", "name": "design.pdf", "path": "/repo/docs/design.pdf", "fallbackPath": "/cache/copy.md"}})
    );

    let image = display(
        "parse_file",
        json!({"path": "/tmp/shot.png"}),
        Some(json!({
            "outputType": "image",
            "path": r"\\?\C:\cache\copy.png",
            "source": {"path": "/tmp/shot.png"}
        })),
    );
    assert_eq!(
        image.action.as_deref(),
        Some(&ToolDisplayAction::OpenFile {
            name: "shot.png".into(),
            path: r"C:\cache\copy.png".into(),
            fallback_path: Some("/tmp/shot.png".into())
        })
    );

    assert_eq!(
        display("scrape_url", json!({"url": " https://react.dev"}), None)
            .action
            .as_deref(),
        Some(&ToolDisplayAction::OpenUrl {
            url: "https://react.dev".into()
        })
    );

    let checkout = display(
        "card_checkout",
        json!({"amount": "23.06", "currency": "USD", "payButton": "private"}),
        Some(json!({"status": "card_required"})),
    );
    assert_eq!(
        serde_json::to_value(checkout).unwrap(),
        json!({"label": "Card Checkout", "summary": "Paying 23.06 USD", "status": "completed", "action": {"kind": "saveCard"}})
    );
}

#[test]
fn row_summary_is_one_line_and_unicode_safe() {
    for (question, preview, has_more) in [
        ("a".repeat(300), "a".repeat(300), false),
        ("🦀".repeat(301), "🦀".repeat(300), true),
        ("First\nSecond".into(), "First".into(), true),
        ("First\r\nSecond".into(), "First".into(), true),
        ("First\n".into(), "First".into(), true),
        (String::new(), String::new(), false),
    ] {
        let (row, actual_has_more) =
            shortened(display("ask_question", json!({"question": question}), None));
        assert_eq!(row.summary, preview);
        assert_eq!(actual_has_more, has_more);
    }
}

#[test]
fn mcp_tool_calls_expose_server_tool_arguments_and_results() {
    let full = display(
        "service_call",
        json!({
            "path": "built-in:posthog/query-run",
            "arguments": { "limit": 10, "query": "SELECT count()\nFROM events" }
        }),
        Some(json!({
            "content": [{ "type": "text", "text": "{\"rows\":[[42]]}" }],
            "isError": false
        })),
    );
    assert_eq!(full.label, None);
    assert_eq!(
        full.summary,
        "limit=10, query=\"SELECT count() FROM events\""
    );
    assert_eq!(full.status, ToolStatus::Completed);
    assert_eq!(full.error, None);
    let mcp = full.mcp.as_ref().expect("mcp display");
    assert_eq!(mcp.server.as_deref(), Some("built-in:posthog"));
    assert_eq!(mcp.tool.as_deref(), Some("query-run"));
    assert!(
        mcp.arguments
            .as_deref()
            .unwrap()
            .contains("\"query\": \"SELECT count()\\nFROM events\"")
    );
    assert_eq!(
        mcp.result.as_deref(),
        Some("{\n  \"rows\": [\n    [\n      42\n    ]\n  ]\n}")
    );

    let (preview, has_more) = shortened(full);
    assert!(has_more);
    let preview_mcp = preview.mcp.as_ref().expect("preview mcp");
    assert_eq!(preview_mcp.server.as_deref(), Some("built-in:posthog"));
    assert_eq!(preview_mcp.tool.as_deref(), Some("query-run"));
    assert_eq!(preview_mcp.arguments, None);
    assert_eq!(preview_mcp.result, None);
}

#[test]
fn mcp_tool_call_handles_stringified_payloads_and_is_error() {
    let error_call = display(
        "service_call",
        json!({
            "path": "built-in:linear/get_issue",
            "arguments": "{\"id\":\"ENG-999\"}"
        }),
        Some(json!({
            "content": "[{\"type\":\"text\",\"text\":\"Issue ENG-999 not found\"}]",
            "isError": true
        })),
    );
    assert_eq!(error_call.status, ToolStatus::Failed);
    assert_eq!(error_call.error.as_deref(), Some("Issue ENG-999 not found"));
    assert_eq!(error_call.summary, "id=\"ENG-999\"");
    // Short single-line error is not duplicated into result.
    assert_eq!(error_call.mcp.as_ref().unwrap().result, None);

    let structured = display(
        "service_call",
        json!({ "path": "custom:local:cad/export", "arguments": {} }),
        Some(json!({ "structuredContent": "{\"saved\":true}" })),
    );
    assert_eq!(structured.summary, "");
    assert_eq!(structured.mcp.as_ref().unwrap().arguments, None);
    assert_eq!(
        structured.mcp.as_ref().unwrap().result.as_deref(),
        Some("{\n  \"saved\": true\n}")
    );
}

#[test]
fn mcp_discovery_and_request_tools_include_server_and_counts() {
    let described = display(
        "service_describe",
        json!({ "server": "built-in:posthog" }),
        Some(json!({
            "tools": [
                { "path": "built-in:posthog/query-run", "policy": "enabled" },
                { "path": "built-in:posthog/events-list", "policy": "ask" }
            ]
        })),
    );
    assert_eq!(described.label.as_deref(), Some("Listed Tools"));
    assert_eq!(described.summary, "(2 tools)");
    assert_eq!(
        described.mcp.as_ref().unwrap().server.as_deref(),
        Some("built-in:posthog")
    );
    assert_eq!(
        described.mcp.as_ref().unwrap().result.as_deref(),
        Some("query-run\nevents-list")
    );

    let schema = display(
        "service_tool_describe",
        json!({ "paths": ["built-in:posthog/query-run"] }),
        Some(json!({
            "tools": [{
                "path": "built-in:posthog/query-run",
                "description": "Run a HogQL query\nSecond line"
            }]
        })),
    );
    assert_eq!(schema.label.as_deref(), Some("Read Tool Schema"));
    assert_eq!(schema.summary, "query-run");
    assert_eq!(
        schema.mcp.as_ref().unwrap().result.as_deref(),
        Some("query-run: Run a HogQL query")
    );

    let request = display(
        "request_integration",
        json!({ "integration": "built-in:posthog" }),
        None,
    );
    assert_eq!(
        request.mcp.as_ref().unwrap().server.as_deref(),
        Some("built-in:posthog")
    );

    let search = display(
        "search_integrations",
        json!({ "query": "analytics" }),
        Some(json!({ "results": [{}, {}] })),
    );
    assert_eq!(search.summary, "analytics (2 results)");

    let inputless = display("service_call", Value::Null, None);
    assert_eq!(inputless.summary, "Service tool");

    let no_args = display(
        "service_call",
        json!({ "path": "built-in:posthog/list_projects" }),
        None,
    );
    assert_eq!(no_args.summary, "");
    assert_eq!(
        no_args.mcp.as_ref().unwrap().tool.as_deref(),
        Some("list_projects")
    );
}
