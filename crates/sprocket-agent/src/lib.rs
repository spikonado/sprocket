mod analytics;
mod anthropic;
mod azure;
mod catalog;
mod chatgpt;
mod claude_code;
mod cli_session;
mod context_handoff;
mod convex;
mod gateway;
mod gemini;
mod history;
mod hooks;
mod image_limit;
mod models_dev;
pub mod muse;
mod neon;
mod openai;
mod output;
mod provider;
mod provider_error;
mod reasoning;
mod request_compression;
mod responses_gateway;
mod run;
mod run_settings;
mod secret_redaction;
pub mod services;
mod stream_recovery;
pub mod subagents;
mod submission;
mod thread_title;
mod tools;
mod types;
mod usage;
mod vertex;
mod workspace_context;

pub use analytics::is_sprocket_run_fault;
pub use catalog::{keep_catalog_fresh, model_catalog, served_catalog};
pub use claude_code::ClaudeCode;
pub use muse::Muse;
pub use output::{RunOutcome, RunOutput};
pub use run::{AgentRun, finalize_failed_start, run_agent, start_agent_run};
pub use run_settings::{ModelSettings, SettingsOverrides, resolve_settings};
pub use thread_title::{
    ThreadTitleInput, ThreadTitleProviders, ThreadTitleRequest, generate_thread_title,
};
pub use types::CompletionProvider;
pub use types::RunAgentRequest;
pub use types::{
    ChatGptAccess, ChatGptConnectionUnavailable, ChatGptCredentials, ChatGptSessionDisconnected,
    CliLocator, CliUnavailable, GrokAccess, GrokCredentials,
};

pub(crate) fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}
