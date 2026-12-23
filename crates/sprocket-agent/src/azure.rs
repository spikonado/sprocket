use anyhow::anyhow;
use rig::operation::Completion;
use rig::providers::anthropic::{AnthropicConfig, Messages};
use rig::providers::openai::OpenAIConfig;
use rig::providers::openai::responses_api::wire::Responses;
use rig::providers::openai::wire::Auth;
use rig::{DynModel, Model};

use crate::anthropic;
use crate::catalog::facts_under_id;
use crate::openai::stateless;
use crate::types::AzureCredential;

/// `model` is Sprocket's model ID and `default_deployment` its models.dev Azure ID, which
/// Foundry suggests as the deployment name.
pub(crate) fn azure_model(
    credential: AzureCredential,
    vendor: &str,
    model: &str,
    default_deployment: &str,
    instructions: &str,
    cache_write_ttl: Option<&str>,
) -> anyhow::Result<DynModel<Completion>> {
    match vendor {
        "openai" => Ok(Model::new(
            stateless(responses_wire(
                &credential,
                model,
                default_deployment,
                instructions,
            )),
            rig::rig_reqwest::shared(),
        )
        .erase()),
        "anthropic" => Ok(anthropic::messages_model(
            messages_wire(&credential, model, default_deployment),
            instructions,
            cache_write_ttl,
        )),
        _ => Err(anyhow!("Microsoft Azure does not serve {vendor} models")),
    }
}

fn responses_wire(
    credential: &AzureCredential,
    model: &str,
    default_deployment: &str,
    instructions: &str,
) -> Responses {
    let deployment = deployment_name(credential, model, default_deployment);
    let wire = Responses::new(
        responses_config(credential).with_instructions(instructions),
        deployment,
    );
    match facts_under_id("openai", model, deployment) {
        Some(facts) => wire.with_facts(facts),
        None => wire,
    }
}

fn messages_wire(credential: &AzureCredential, model: &str, default_deployment: &str) -> Messages {
    let deployment = deployment_name(credential, model, default_deployment);
    let wire = messages_config(credential).completion(deployment);
    match facts_under_id("anthropic", model, deployment) {
        Some(facts) => wire.with_facts(facts),
        None => wire,
    }
}

fn responses_config(credential: &AzureCredential) -> OpenAIConfig {
    OpenAIConfig::new(credential.api_key.clone())
        .with_base_url(format!(
            "https://{}.openai.azure.com/openai/v1",
            credential.resource
        ))
        .with_auth(Auth::ApiKeyHeader)
}

/// Foundry's Messages API rejects the `api-key` header and takes Anthropic's `x-api-key`.
fn messages_config(credential: &AzureCredential) -> AnthropicConfig {
    AnthropicConfig::new(credential.api_key.clone()).with_base_url(format!(
        "https://{}.services.ai.azure.com/anthropic",
        credential.resource
    ))
}

fn deployment_name<'a>(
    credential: &'a AzureCredential,
    model: &str,
    default_deployment: &'a str,
) -> &'a str {
    credential
        .deployments
        .iter()
        .find(|deployment| deployment.model == model)
        .map_or(default_deployment, |deployment| &deployment.deployment)
}

#[cfg(test)]
mod tests;
