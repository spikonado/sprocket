use crate::skills::load_workspace_skills;

use super::BUILTIN_SKILLS;

#[test]
fn builtin_skills_load_without_warnings() {
    let workspace = tempfile::tempdir().expect("workspace");
    let loaded = load_workspace_skills(workspace.path(), &[], BUILTIN_SKILLS);
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.skills.len(), BUILTIN_SKILLS.len());
}
