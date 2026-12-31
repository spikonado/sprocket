use sprocket_workspace::{SkillSource, WorkspaceSkill};

use super::skills::resolve_read_skill;

#[test]
fn read_skill_returns_complete_large_builtin_body() {
    let body = format!("{}\nFinal instruction.\n", "λ".repeat(40 * 1024));
    let contents = Box::leak(
        format!("---\nname: demo\ndescription: Demo skill\n---\n{body}").into_boxed_str(),
    );
    let skills = [WorkspaceSkill {
        name: "demo".to_string(),
        description: "Demo skill".to_string(),
        disable_model_invocation: true,
        requires_integration: Some("kicad".to_string()),
        source: SkillSource::BuiltIn { contents },
    }];

    let value = resolve_read_skill(&skills, "demo").expect("should resolve");
    assert_eq!(value, serde_json::json!({ "content": body }));
}
