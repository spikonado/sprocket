use super::*;

#[test]
fn integral_floats_decode_as_integers() {
    let value = Value::Array(vec![Value::Float64(5.0), Value::Float64(0.5)]);
    assert_eq!(value_to_plain_json(value).to_string(), "[5,0.5]");
}

#[test]
fn cleans_masking_lines_prefixes_and_stack_frames() {
    let raw = concat!(
        "[Request ID: 84f5068c0836218d] Server Error\n",
        "Uncaught ConvexError: The webpage is too complex and could not be parsed as Markdown.\n",
        "    at handler (../src/convex/webTools.ts:130:2)"
    );
    assert_eq!(
        clean_function_error_message(raw).as_deref(),
        Some("The webpage is too complex and could not be parsed as Markdown.")
    );
}

#[test]
fn masked_errors_name_the_failed_function() {
    let err = decode_function_result::<serde_json::Value>(
        FunctionResult::ErrorMessage("[Request ID: 0d45611fde71c0f2] Server Error".to_string()),
        "agentRuntime:issueGatewayCredential",
    )
    .expect_err("should fail");
    assert_eq!(
        err.to_string(),
        "agentRuntime:issueGatewayCredential failed without a readable error."
    );
}

#[test]
fn convex_error_uses_string_data_when_production_redacts_the_message() {
    let err = decode_function_result::<serde_json::Value>(
        FunctionResult::ConvexError(ConvexError {
            message: "[Request ID: 0d45611fde71c0f2] Server Error".to_string(),
            data: Value::String(
                "Finish or cancel the active run before sending another message.".to_string(),
            ),
        }),
        "subagents:createOrSend",
    )
    .expect_err("should fail");
    assert_eq!(
        err.to_string(),
        "Finish or cancel the active run before sending another message."
    );
}

#[test]
fn convex_error_falls_back_to_message_when_data_is_not_a_string() {
    let err = decode_function_result::<serde_json::Value>(
        FunctionResult::ConvexError(ConvexError {
            message: "Uncaught ConvexError: boom\n    at handler (../src/convex/webTools.ts:1:0)"
                .to_string(),
            data: Value::Object(Default::default()),
        }),
        "webTools:search",
    )
    .expect_err("should fail");
    assert_eq!(err.to_string(), "boom");
}

#[test]
fn labeled_convex_error_uses_string_data_when_production_redacts_the_message() {
    let err = decode_labeled_function_result::<serde_json::Value>(
        FunctionResult::ConvexError(ConvexError {
            message: "[Request ID: 0d45611fde71c0f2] Server Error".to_string(),
            data: Value::String(
                "Finish or cancel the active run before sending another message.".to_string(),
            ),
        }),
        "subagents:createOrSend",
    )
    .expect_err("should fail");
    assert_eq!(
        err.to_string(),
        "subagents:createOrSend: Finish or cancel the active run before sending another message."
    );
}
