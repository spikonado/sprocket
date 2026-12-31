use serde_json::json;
use sprocket_transcript::LocalCopyStatus;

use crate::routes::transcript_rows::test_support::{
    cached, prompt, state, text, thread_rows, tool,
};
use crate::routes::transcript_rows::{Request, open};

#[tokio::test]
async fn local_only_threads_show_their_readable_saved_parts() {
    let (state, _root) = state();
    let store = &state.host.transcript;
    let saved = [
        prompt(0, "run", None),
        tool(
            1,
            "run",
            "orphan-result",
            json!({"callId":"orphan", "name":"parse_file",
            "input":{"path":"saved.txt"}, "status":"completed", "output":{"source":{"path":"saved.txt"}}}),
        ),
    ];
    for status in [
        json!({"threadId":"thread", "status":"present", "title":null, "repositoryKey":"r",
            "parentThreadId":null, "lastMessageAt":1.0, "totalParts":2.0}),
        json!({"threadId":"thread", "status":"expired"}),
    ] {
        let status = serde_json::from_value::<LocalCopyStatus>(status).unwrap();
        store
            .reconcile_local_copy(
                "user",
                "thread",
                status.status,
                |from, to| {
                    let parts = saved[from as usize..to as usize].iter().rev().cloned();
                    futures::future::ready(Ok(parts.collect()))
                },
                |_| futures::future::ready(Ok(None)),
            )
            .await
            .unwrap();
    }
    // A failed download left a newer part past a gap that can't be fetched anymore.
    store
        .append_parts("user", "thread", &[text(5, "run")])
        .await
        .unwrap();
    let rows = thread_rows(&state, cached());
    rows.ready(&|| {}).await.unwrap();
    let (snapshot, ..) = open(&rows, &Request::Thread { before: None })
        .await
        .unwrap();
    assert_eq!(
        snapshot
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<_>>(),
        ["prompt:run:prompt:run:0:0", "work:run:orphan-result:0"]
    );
}
