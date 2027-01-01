use super::*;

fn snapshot(question_id: &str, status: &str) -> QuestionSnapshot {
    QuestionSnapshot {
        question_id: question_id.to_string(),
        thread_id: "t1".to_string(),
        status: status.to_string(),
        answer: (status == "answered").then(|| QuestionAnswer {
            option_id: Some("safe".to_string()),
            ..QuestionAnswer::default()
        }),
        detail: None,
    }
}

#[tokio::test]
async fn cancelled_questions_fail_the_poll_as_an_ordinary_tool_error() {
    let error = question_result_from_snapshot(&snapshot("q1", "cancelled"), None, &[])
        .await
        .unwrap_err();
    assert_eq!(error.kind(), rig::tool::ToolErrorKind::Other);
}
