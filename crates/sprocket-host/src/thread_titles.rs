use std::collections::BTreeMap;
use std::sync::Arc;

use convex::Value;
use sprocket_agent::{
    CompletionProvider, ThreadTitleInput, ThreadTitleProviders, ThreadTitleRequest,
    generate_thread_title,
};

use crate::Host;

/// Convex grants a title only for a thread's first prompt, so every launch can ask.
pub(crate) fn spawn_automatic(host: &Host, user_id: String, run_id: String, prompt: String) {
    if prompt.trim().is_empty() {
        return;
    }
    let host = host.clone();
    tokio::spawn(async move {
        let result = async {
            let request = host
                .convex_client_for(&user_id)
                .await?
                .mutate::<Option<ThreadTitleRequest>>(
                    "threadTitles:requestAutomatic",
                    request_args("runId", run_id.clone()),
                )
                .await?;
            match request {
                Some(request) => {
                    generate(
                        &host,
                        &user_id,
                        request,
                        ThreadTitleInput::FirstPrompt(prompt),
                    )
                    .await
                }
                None => Ok(()),
            }
        }
        .await;
        if let Err(error) = result {
            tracing::warn!("naming the thread of run {run_id} failed: {error:#}");
        }
    });
}

pub async fn regenerate(host: &Host, user_id: &str, thread_id: &str) -> anyhow::Result<()> {
    host.native_auth.require_user(user_id).await?;
    let client = host.convex_client_for(user_id).await?;
    // The grant stamps the rename key, so a rename during the download still wins.
    let request = client
        .mutate::<ThreadTitleRequest>(
            "threadTitles:requestRegeneration",
            request_args("threadId", thread_id.to_owned()),
        )
        .await?;
    let _lease = host.transcript.open_thread(user_id, thread_id).await?;
    let total =
        crate::work_sync::reconcile(&client, &host.transcript, user_id, thread_id, 0).await?;
    let parts = host
        .transcript
        .read_parts_range(user_id, thread_id, 0, total)
        .await?;
    generate(
        host,
        user_id,
        request,
        ThreadTitleInput::Conversation(parts),
    )
    .await
}

fn request_args(key: &str, id: String) -> BTreeMap<String, Value> {
    BTreeMap::from([
        (key.to_owned(), Value::String(id)),
        (
            "knownProviders".to_owned(),
            CompletionProvider::known_providers_arg(),
        ),
    ])
}

async fn generate(
    host: &Host,
    user_id: &str,
    request: ThreadTitleRequest,
    input: ThreadTitleInput,
) -> anyhow::Result<()> {
    generate_thread_title(
        host.convex.anonymous().await?,
        request,
        input,
        ThreadTitleProviders {
            chatgpt_credentials: Some(host.chatgpt_credentials.for_user(user_id.to_owned())),
            grok_credentials: Some(host.grok_credentials.for_user(user_id.to_owned())),
            claude_code: host.claude_code.clone(),
            muse: host.muse.clone(),
            cwd: std::env::temp_dir(),
            gateway: Arc::clone(&host.gateway),
        },
    )
    .await
}
