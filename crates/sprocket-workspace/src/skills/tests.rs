use std::fs;

use crate::test_support::temp_workspace;

use super::*;

fn write_skill(dir: &Path, name: &str, description: &str, body: &str) {
    write_skill_with_frontmatter(dir, name, description, body, "");
}

fn write_skill_with_frontmatter(
    dir: &Path,
    name: &str,
    description: &str,
    body: &str,
    frontmatter: &str,
) {
    let skill_dir = dir.join(name);
    fs::create_dir_all(&skill_dir).expect("skill dir");
    fs::write(
        skill_dir.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: {description}\n{frontmatter}---\n{body}\n"),
    )
    .expect("skill file");
}

#[test]
fn loads_builtin_skills_after_many_user_skills() {
    let root = temp_workspace();
    let user_skills = root.join("user-skills");
    for i in 0..130 {
        write_skill(&user_skills, &format!("skill-{i}"), "user skill", "body");
    }
    let builtin = [BuiltinSkill {
        name: "builtin",
        contents: "---\nname: builtin\ndescription: built-in\n---\nbuiltin body\n",
        integration: None,
    }];

    let loaded = load_workspace_skills(&root, &[user_skills], &builtin);
    let skill = loaded
        .skills
        .iter()
        .find(|skill| skill.name == "builtin")
        .unwrap();
    assert_eq!(read_skill_content(skill).unwrap().content, "builtin body\n");
    assert_eq!(loaded.skills.len(), 131);
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    fs::remove_dir_all(root).ok();
}

#[test]
fn parses_and_normalizes_description_scalars() {
    for scalar in [
        "Handle PDFs when needed",
        "|\n  Handle PDFs\n\n  when needed",
        ">\n  Handle PDFs\n  when needed",
        "Handle PDFs\n  when needed",
        "\"Handle PDFs\nwhen needed\"",
        "\"  Handle\\tPDFs\\nwhen   needed  \"",
    ] {
        let contents = format!(
            "---\nname: demo\ndescription: {scalar}\ndisable-model-invocation: true\nmetadata:\n  description: ignored\n---\n# Body\n"
        );
        let parsed = parse_skill_markdown(&contents).expect(scalar);
        assert_eq!(parsed.description, "Handle PDFs when needed", "{scalar}");
        assert_eq!(parsed.name, "demo");
        assert!(parsed.disable_model_invocation);
        assert_eq!(parsed.body, "# Body\n");
    }
}

#[test]
fn preserves_indented_frontmatter_delimiters_in_descriptions() {
    for closing in ["---", "--- \t"] {
        let contents =
            format!("---\nname: demo\ndescription: |\n  First\n  ---\n  Last\n{closing}\n# Body\n");
        let parsed = parse_skill_markdown(&contents).expect("literal description");
        assert_eq!(parsed.description, "First --- Last");
        assert_eq!(parsed.body, "# Body\n");
    }
}

#[test]
fn rejects_missing_or_empty_descriptions() {
    for frontmatter in ["", "description:", "description: \"  \\t\\n  \""] {
        let contents = format!("---\nname: demo\n{frontmatter}\n---\nbody\n");
        let error = parse_skill_markdown(&contents).expect_err(frontmatter);
        assert_eq!(error, "missing or empty description", "{frontmatter}");
    }
}

#[test]
fn discovers_large_frontmatter_and_returns_complete_file_content() {
    let root = temp_workspace();
    let skills = root.join(".sprocket/skills");
    let skill_dir = skills.join("huge");
    gix::init(&root).expect("git repository");
    fs::create_dir_all(&skill_dir).unwrap();

    let body = format!("{}\nFinal instruction.\n", "λ".repeat(40 * 1024));
    let description = "λ".repeat(6000);
    let metadata = "x".repeat(10 * 1024);
    let contents =
        format!("---\nname: huge\ndescription: {description}\nmetadata: {metadata}\n---\n{body}");
    fs::write(skill_dir.join("SKILL.md"), &contents).unwrap();

    let loaded = load_workspace_skills(&root, &[], &[]);
    assert_eq!(loaded.skills.len(), 1);
    assert_eq!(loaded.skills[0].name, "huge");
    assert_eq!(loaded.skills[0].description, description);

    let content = read_skill_content(&loaded.skills[0]).expect("read");
    assert_eq!(content.content, body);

    fs::remove_dir_all(root).ok();
}
