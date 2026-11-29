use crate::skills::load_workspace_skills;

use super::{BUILTIN_SKILL_INTEGRATIONS, BUILTIN_SKILLS};

#[test]
fn builtin_skills_load_with_integration_requirements() {
    let workspace = tempfile::tempdir().expect("workspace");
    let loaded = load_workspace_skills(workspace.path(), &[], BUILTIN_SKILLS);
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.skills.len(), BUILTIN_SKILLS.len());
    for &(name, integration) in BUILTIN_SKILL_INTEGRATIONS {
        let skill = loaded
            .skills
            .iter()
            .find(|skill| skill.name == name)
            .expect("packaged skill");
        assert_eq!(skill.requires_integration.as_deref(), Some(integration));
    }
}
