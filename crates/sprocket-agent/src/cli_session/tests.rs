use super::*;
use rig::message::{AssistantContent, AssistantMessage, Origin};

fn turn(messages: Value) -> Turn {
    let body = json!({
        "model": "claude-opus-5-5",
        "system": [{ "type": "text", "text": "Workspace notes", "cache_control": { "type": "ephemeral" } }],
        "tools": [{ "name": "exec_cmd", "description": "Run a command", "input_schema": { "type": "object" } }],
        "output_config": { "effort": "high" },
        "messages": messages,
    });
    Turn::parse(&serde_json::to_vec(&body).unwrap(), "Base instructions").unwrap()
}

fn user(text: &str) -> Value {
    json!({ "role": "user", "content": [{ "type": "text", "text": text }] })
}

fn tool_call(id: &str) -> Value {
    json!({
        "role": "assistant",
        "content": [
            { "type": "thinking", "thinking": "plan", "signature": "sig" },
            { "type": "tool_use", "id": id, "name": "exec_cmd", "input": { "cmd": "ls" } },
        ],
    })
}

fn tool_result(id: &str) -> Value {
    json!({
        "role": "user",
        "content": [{
            "type": "tool_result",
            "tool_use_id": id,
            "content": [{ "type": "text", "text": "Cargo.toml" }],
            "cache_control": { "type": "ephemeral" },
        }],
    })
}

fn live(turn: &Turn, awaiting: Awaiting) -> LiveSession {
    LiveSession {
        id: "session".to_string(),
        launch: turn.launch.clone(),
        messages: turn.hashes.clone(),
        awaiting,
    }
}

#[test]
fn parse_reads_what_the_cli_takes() {
    let turn = turn(json!([{ "role": "user", "content": "Hi" }]));

    assert_eq!(turn.system_prompt, "Base instructions\n\nWorkspace notes");
    assert_eq!(turn.launch.effort.as_deref(), Some("high"));
    assert_eq!(
        serde_json::to_value(&turn.tools).unwrap(),
        json!([{ "name": "exec_cmd", "description": "Run a command", "inputSchema": { "type": "object" } }])
    );
    assert_eq!(turn.messages, [user("Hi")]);
}

#[test]
fn tool_results_answer_the_calls_the_cli_holds() {
    let first = turn(json!([user("List files")]));
    let session = live(&first, Awaiting::ToolResults(vec!["toolu_1".to_string()]));
    let next = turn(json!([
        user("List files"),
        tool_call("toolu_1"),
        tool_result("toolu_1")
    ]));

    let Plan::AnswerTools(results) = plan(&next, Some(&session), None) else {
        panic!("expected tool answers");
    };
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].0, "toolu_1");
    assert_eq!(
        mcp::tool_result(&results[0].1),
        CallToolResult::success(vec![rmcp::model::ContentBlock::text("Cargo.toml")])
    );

    let handoff = turn(json!([
        user("List files"),
        tool_call("toolu_1"),
        tool_result("toolu_1"),
        user("Write a handoff")
    ]));
    let Plan::AnswerTools(results) = plan(&handoff, Some(&session), None) else {
        panic!("expected tool answers");
    };
    assert_eq!(
        mcp::tool_result(&results[0].1),
        CallToolResult::success(vec![
            rmcp::model::ContentBlock::text("Cargo.toml"),
            rmcp::model::ContentBlock::text("Write a handoff"),
        ])
    );
}

#[test]
fn a_finished_turn_continues_with_the_new_prompt() {
    let first = turn(json!([user("Hi")]));
    let session = live(&first, Awaiting::TurnEnd);
    let reply = json!({ "role": "assistant", "content": [{ "type": "text", "text": "Hello" }] });
    let next = turn(json!([user("Hi"), reply, user("Thanks")]));

    assert_eq!(
        plan(&next, Some(&session), None),
        Plan::Continue(vec![json!({ "type": "text", "text": "Thanks" })])
    );
}

#[test]
fn the_latest_reply_names_the_session_to_resume() {
    const SESSION: &str = "6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
    let reply = |response_id: &str| {
        let mut origin = Origin::new("anthropic", "anthropic", "claude-opus-5-5");
        origin.response_id = Some(response_id.to_string());
        Message::Assistant(
            AssistantMessage::new(vec![AssistantContent::text("Hello")]).with_origin(origin),
        )
    };
    let resume = resume_point(&[reply("msg_old"), reply(SESSION), Message::user("Thanks")])
        .expect("the latest reply names a session");
    assert_eq!(resume_point(&[reply(SESSION), reply("msg_other")]), None);

    let reply = json!({ "role": "assistant", "content": [{ "type": "text", "text": "Hello" }] });
    let next = turn(json!([user("Hi"), reply, user("Thanks")]));
    let after_tools = turn(json!([
        user("Hi"),
        tool_call("call"),
        tool_result("call"),
        user("Thanks")
    ]));

    assert_eq!(
        plan(&next, None, Some(&resume)),
        Plan::Resume {
            session_id: SESSION.to_string(),
            content: vec![json!({ "type": "text", "text": "Thanks" })],
        }
    );
    assert_eq!(
        plan(&after_tools, None, Some(&resume)),
        Plan::Resume {
            session_id: SESSION.to_string(),
            content: vec![
                json!({ "type": "text", "text": "Sprocket recorded these results for your tool calls:\n<tool_result id=\"call\">\nCargo.toml\n</tool_result>\n" }),
                json!({ "type": "text", "text": "Thanks" }),
            ],
        }
    );
}

#[test]
fn changed_history_starts_over_from_a_checkpoint() {
    let first = turn(json!([user("Hi")]));
    let session = live(&first, Awaiting::TurnEnd);
    let summary = turn(json!([user("Summary of the work"), user("Keep going")]));

    assert_eq!(plan(&summary, Some(&session), None), Plan::Fresh);
}

#[test]
fn checkpoint_keeps_user_images_and_omits_tool_images() {
    let image = json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": "AAAA" } });
    let mut screenshot = tool_result("toolu_1");
    screenshot["content"][0]["content"]
        .as_array_mut()
        .unwrap()
        .push(image.clone());
    let messages = turn(json!([
        user("List files"),
        tool_call("toolu_1"),
        screenshot,
        { "role": "assistant", "content": [{ "type": "text", "text": "Done" }] },
        { "role": "user", "content": [{ "type": "text", "text": "Look" }, image] },
    ]))
    .messages;

    let content = checkpoint(&messages, ScriptedCli::TOOL_PREFIX);

    assert_eq!(content.len(), 3);
    assert_eq!(
        content[0]["text"],
        "Sprocket recorded this conversation before you joined it. Continue it as its assistant.\n\
         <conversation-checkpoint>\n\
         <user>\nList files\n</user>\n\
         <assistant>\n<tool_call id=\"toolu_1\" name=\"mcp__sprocket__exec_cmd\">{\"cmd\":\"ls\"}</tool_call>\n</assistant>\n\
         <user>\n<tool_result id=\"toolu_1\">\nCargo.toml\n\
         [This image output isn't replayed. Call the tool again to see it.]\n</tool_result>\n</user>\n\
         <assistant>\nDone\n</assistant>\n\
         </conversation-checkpoint>"
    );
    assert_eq!(content[1], json!({ "type": "text", "text": "Look" }));
    assert_eq!(content[2], image);
}

#[test]
fn checkpoint_after_tool_results_asks_to_continue() {
    let messages = turn(json!([
        user("List files"),
        tool_call("toolu_1"),
        tool_result("toolu_1")
    ]))
    .messages;

    let content = checkpoint(&messages, "");

    assert_eq!(
        content.last(),
        Some(&json!({ "type": "text", "text": "Continue from the checkpoint." }))
    );
}

#[derive(Clone, Default)]
struct ScriptedCli(Arc<std::sync::Mutex<Script>>);

#[derive(Default)]
struct Script {
    events: std::collections::VecDeque<Event>,
    sessions: Vec<String>,
    prompts: Vec<Vec<Value>>,
    answers: Vec<String>,
}

impl Cli for ScriptedCli {
    type Process = Self;

    const NAME: &'static str = "Scripted CLI";
    const ERROR_CODE: &'static str = "scripted_cli_error";
    const TOOL_PREFIX: &'static str = "mcp__sprocket__";

    fn spawn(&self, spawn: Spawn<'_>) -> anyhow::Result<Self> {
        self.0
            .lock()
            .unwrap()
            .sessions
            .push(spawn.session.id().to_string());
        Ok(self.clone())
    }
}

impl CliProcess for ScriptedCli {
    fn send_user(&self, content: Vec<Value>) {
        self.0.lock().unwrap().prompts.push(content);
    }

    fn answer(&self, tool_use_id: &str, _result: CallToolResult) {
        self.0.lock().unwrap().answers.push(tool_use_id.to_string());
    }

    async fn next_event(&mut self) -> Event {
        self.0
            .lock()
            .unwrap()
            .events
            .pop_front()
            .expect("script exhausted")
    }
}

fn scripted_run(cli: &ScriptedCli) -> Arc<Run<ScriptedCli>> {
    Arc::new(Run {
        cli: cli.clone(),
        instructions: "Base instructions".to_string(),
        cwd: PathBuf::from("."),
        state: Arc::new(tokio::sync::Mutex::new(RunState {
            resume: None,
            session: None,
        })),
    })
}

/// Reads one completion the way Rig does and returns the session ids it names.
async fn complete(run: &Arc<Run<ScriptedCli>>, input: Turn) -> Vec<String> {
    let state = Arc::clone(&run.state).lock_owned().await;
    let mut stream = TurnStream::start(Arc::clone(run), state, input)
        .await
        .unwrap();
    let mut session_ids = Vec::new();
    loop {
        let frame = stream.next_frame().await.expect("response frame");
        let data = std::str::from_utf8(&frame)
            .unwrap()
            .lines()
            .find_map(|line| line.strip_prefix("data: "))
            .unwrap();
        let event: Value = serde_json::from_str(data).unwrap();
        assert_ne!(event["type"], "error", "{event}");
        if event["type"] == "message_start" {
            session_ids.push(event["message"]["id"].as_str().unwrap().to_string());
        }
        // Rig drops its response stream at this event, without reading message_stop.
        if event["type"] == "message_delta" {
            return session_ids;
        }
    }
}

#[tokio::test]
async fn terminal_delta_preserves_the_session_for_tool_results_and_followup_prompts() {
    let cli = ScriptedCli::default();
    cli.0.lock().unwrap().events.extend([
        Event::Stream(json!({ "type": "message_start", "message": { "id": "first" } })),
        Event::Stream(json!({ "type": "content_block_start", "content_block": {
            "type": "tool_use", "id": "toolu_1", "name": "exec_cmd"
        } })),
        Event::Stream(json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" } })),
        Event::Stream(json!({ "type": "message_stop" })),
        Event::Stream(json!({ "type": "message_start", "message": { "id": "second" } })),
        Event::Stream(json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" } })),
        Event::Stream(json!({ "type": "message_stop" })),
        Event::TurnEnd { error: Value::Null },
        Event::Stream(json!({ "type": "message_start", "message": { "id": "third" } })),
        Event::Stream(json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" } })),
    ]);
    let run = scripted_run(&cli);
    let inputs = [
        turn(json!([user("List files")])),
        turn(json!([
            user("List files"),
            tool_call("toolu_1"),
            tool_result("toolu_1")
        ])),
        turn(json!([
            user("List files"), tool_call("toolu_1"), tool_result("toolu_1"),
            { "role": "assistant", "content": [{ "type": "text", "text": "Done" }] },
            user("Thanks")
        ])),
    ];
    let mut session_ids = Vec::new();
    for input in inputs {
        session_ids.extend(complete(&run, input).await);
    }
    let script = cli.0.lock().unwrap();
    assert_eq!(script.sessions.len(), 1);
    assert_eq!(session_ids, vec![script.sessions[0].clone(); 3]);
    assert_eq!(script.answers, ["toolu_1"]);
    assert_eq!(script.prompts.len(), 2);
    assert_eq!(
        script.prompts[1],
        vec![json!({ "type": "text", "text": "Thanks" })]
    );
}

#[tokio::test]
async fn a_cli_that_exits_before_taking_tool_results_is_replayed_from_a_checkpoint() {
    let cli = ScriptedCli::default();
    cli.0.lock().unwrap().events.extend([
        Event::Stream(json!({ "type": "message_start", "message": { "id": "first" } })),
        Event::Stream(json!({ "type": "content_block_start", "content_block": {
            "type": "tool_use", "id": "toolu_1", "name": "exec_cmd"
        } })),
        Event::Stream(json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" } })),
        Event::Exited("killed".to_string()),
        Event::Stream(json!({ "type": "message_start", "message": { "id": "second" } })),
        Event::Stream(json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" } })),
    ]);
    let run = scripted_run(&cli);
    complete(&run, turn(json!([user("List files")]))).await;
    let replayed = complete(
        &run,
        turn(json!([
            user("List files"),
            tool_call("toolu_1"),
            tool_result("toolu_1")
        ])),
    )
    .await;
    let script = cli.0.lock().unwrap();
    assert_eq!(script.sessions.len(), 2);
    assert_eq!(replayed, [script.sessions[1].clone()]);
}
