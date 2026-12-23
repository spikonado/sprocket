use anyhow::anyhow;
use rig::operation::Completion;
use rig::providers::anthropic::wire::Auth;
use rig::providers::anthropic::{AnthropicConfig, Messages};
use rig::providers::openai::OpenAIConfig;
use rig::providers::openai::responses_api::wire::Responses;
use rig::{DynModel, Model};

use crate::catalog::facts_under_id;
use crate::openai::stateless;
use crate::types::NeonCredential;
use crate::{anthropic, gemini};

/// `model` is Sprocket's model ID and `neon_model` Neon's, such as `gpt-6-1-sol`.
pub(crate) fn neon_model(
    credential: NeonCredential,
    vendor: &str,
    model: &str,
    neon_model: &str,
    instructions: &str,
    cache_write_ttl: Option<&str>,
) -> anyhow::Result<DynModel<Completion>> {
    match vendor {
        "openai" | "xai" => Ok(Model::new(
            stateless(responses_wire(
                &credential,
                vendor,
                model,
                neon_model,
                instructions,
            )),
            rig::rig_reqwest::shared(),
        )
        .erase()),
        "anthropic" => Ok(anthropic::messages_model(
            messages_wire(&credential, model, neon_model),
            instructions,
            cache_write_ttl,
        )),
        "google" => gemini::neon_generate_content_model(
            &credential.base_url,
            &credential.api_key,
            neon_model,
            instructions,
        ),
        _ => Err(anyhow!("Neon AI Gateway does not serve {vendor} models")),
    }
}

fn responses_wire(
    credential: &NeonCredential,
    vendor: &str,
    model: &str,
    neon_model: &str,
    instructions: &str,
) -> Responses {
    let config = OpenAIConfig::new(credential.api_key.clone())
        .with_base_url(format!("{}/openai/v1", credential.base_url))
        .with_instructions(instructions);
    let wire = Responses::new(config, neon_model);
    match facts_under_id(vendor, model, neon_model) {
        Some(facts) => wire.with_facts(facts),
        None => wire,
    }
}

fn messages_wire(credential: &NeonCredential, model: &str, neon_model: &str) -> Messages {
    let mut config = AnthropicConfig::new(credential.api_key.clone())
        .with_base_url(format!("{}/anthropic", credential.base_url));
    config.dialect.quirks.auth = Auth::OptionalBearer;
    let wire = config.completion(neon_model);
    match facts_under_id("anthropic", model, neon_model) {
        Some(facts) => wire.with_facts(facts),
        None => wire,
    }
}

#[cfg(test)]
mod tests;
