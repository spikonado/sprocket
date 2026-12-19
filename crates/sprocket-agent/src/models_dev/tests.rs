use super::*;

#[test]
fn selects_the_shortest_eligible_id_per_provider() {
    let api: Api = serde_json::from_value(serde_json::json!({
        "vercel": {"models": {
            "openai/gpt-6.1-sol-fast": {"canonical_model_id": "openai/gpt-6.1-sol"},
            "openai/gpt-6.1-sol": {"canonical_model_id": "openai/gpt-6.1-sol"},
        }},
        "opencode": {"models": {
            "flash-free": {"canonical_model_id": "deepseek/flash"},
            "old": {"canonical_model_id": "deepseek/flash", "status": "deprecated"},
            "deepseek-flash": {"canonical_model_id": "deepseek/flash"},
        }},
        "opencode-go": {"models": {
            "flash-free": {"canonical_model_id": "deepseek/flash"},
            "old": {"canonical_model_id": "deepseek/flash", "status": "deprecated"},
            "glm-5.2": {"canonical_model_id": null},
        }},
    }))
    .unwrap();
    let index = index(api);
    assert_eq!(
        index["openai/gpt-6.1-sol"],
        HashMap::from([("vercel", "openai/gpt-6.1-sol".to_string())])
    );
    assert_eq!(
        index["deepseek/flash"],
        HashMap::from([("opencode", "deepseek-flash".to_string())])
    );
    assert_eq!(index.len(), 2);
}
