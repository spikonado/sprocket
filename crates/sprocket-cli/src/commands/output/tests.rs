use super::*;
use sprocket_server::cli_protocol::CliRunSettings;

#[test]
fn start_keeps_the_resolved_settings_for_the_run_header() {
    let mut output = Output::new();
    output
        .start(RunStarted {
            run_id: "run".into(),
            thread_id: "thread".into(),
            settings: CliRunSettings {
                model: "model".into(),
                reasoning: "high".into(),
                service_tier: "ultrafast".into(),
            },
        })
        .unwrap();
    assert_eq!(
        run_header(output.started().unwrap()),
        "Thread thread | Run run\nModel model | Reasoning high | Service tier ultrafast"
    );
}
