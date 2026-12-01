use std::path::Path;

use sprocket_workspace::{
    SkillSource, WorkspaceInstruction, WorkspaceInstructionSource, WorkspaceSkill,
};

use super::{WorkspaceContext, unseen};

fn context_with_integrations(
    instructions: &[WorkspaceInstruction],
    skills: &[WorkspaceSkill],
    integrations: &[String],
    ready_integrations: &[String],
) -> WorkspaceContext {
    WorkspaceContext::new(
        instructions,
        skills,
        integrations,
        ready_integrations,
        "thread-id",
        Path::new("/data/transcripts/user/thread-id"),
        Path::new("/tmp/project"),
    )
}

fn context(instructions: &[WorkspaceInstruction], skills: &[WorkspaceSkill]) -> WorkspaceContext {
    context_with_integrations(instructions, skills, &[], &[])
}

fn instructions_text(instructions: &[WorkspaceInstruction], skills: &[WorkspaceSkill]) -> String {
    let [instructions, _] = context(instructions, skills).prompts(Path::new("/tmp/project"));
    instructions.text
}

fn skill(name: &str, description: &str, disable_model_invocation: bool) -> WorkspaceSkill {
    WorkspaceSkill {
        name: name.to_string(),
        description: description.to_string(),
        disable_model_invocation,
        requires_integration: None,
        source: SkillSource::BuiltIn { contents: "" },
    }
}

#[test]
fn renders_skills_for_model_invocation() {
    let text = instructions_text(
        &[],
        &[
            skill("pdf-processing", "Handle\nPDFs", false),
            skill("deploy", "Deploy production", true),
        ],
    );
    assert!(
        text.contains("<SKILLS>\n- name: pdf-processing\n  description: Handle PDFs\n</SKILLS>")
    );
    assert!(!text.contains("deploy"));

    let text = instructions_text(&[], &[skill("deploy", "Deploy production", true)]);
    assert!(text.contains("No skills are available for model invocation."));
}

#[test]
fn advertises_integration_skills_only_when_ready() {
    let mut pcb_skill = skill("designing-pcbs", "Design boards", false);
    pcb_skill.requires_integration = Some("built-in:kicad".to_string());
    let mut manual_skill = skill("manual-pcb", "Manual board workflow", true);
    manual_skill.requires_integration = Some("built-in:kicad".to_string());
    let skills = [
        skill("general", "General workflow", false),
        pcb_skill,
        manual_skill,
    ];
    let installed =
        ["KiCad (ID `built-in:kicad`): Design electronics. Access: CLI `kicad-cli`.".to_string()];
    let without_ready = context_with_integrations(&[], &skills, &installed, &[]);
    let with_ready =
        context_with_integrations(&[], &skills, &installed, &["built-in:kicad".to_string()]);
    let shown = without_ready.prompts(Path::new("/tmp/project"));
    assert!(shown[0].text.contains("- name: general\n"));
    assert!(!shown[0].text.contains("- name: designing-pcbs\n"));
    let changes = unseen(&shown, with_ready.prompts(Path::new("/tmp/project")));
    assert_eq!(changes.len(), 1);
    assert!(changes[0].text.contains("- name: general\n"));
    assert!(changes[0].text.contains("- name: designing-pcbs\n"));
    assert!(!changes[0].text.contains("- name: manual-pcb\n"));
}

#[test]
fn renders_ready_integrations_with_tool_usage() {
    let entries = [
        "KiCad (ID `built-in:kicad`): Design electronics. Access: CLI `kicad-cli`.".to_string(),
        "Files (ID `custom:local:files`): Custom MCP server. Access: MCP server `custom:local:files`."
            .to_string(),
    ];
    let [instructions, _] = context_with_integrations(
        &[],
        &[],
        &entries,
        &["built-in:kicad".into(), "custom:local:files".into()],
    )
    .prompts(Path::new("/tmp/project"));
    let integrations = instructions
        .text
        .split("\n\n## ")
        .find_map(|section| section.strip_prefix("Ready integrations\n\n"))
        .unwrap();
    assert_eq!(integrations, format!("- {}\n- {}", entries[0], entries[1]));
}

#[test]
fn renders_user_instructions_before_workspace_instructions() {
    let instruction = |source, contents: &str| WorkspaceInstruction {
        path: String::new(),
        directory: String::new(),
        contents: contents.to_string(),
        truncated: false,
        source,
    };
    let text = instructions_text(
        &[
            instruction(WorkspaceInstructionSource::Workspace, "Workspace rule."),
            instruction(WorkspaceInstructionSource::User, "User rule."),
        ],
        &[],
    );
    let user = text
        .find("### The user's AGENTS.md\n<INSTRUCTIONS>\nUser rule.")
        .unwrap();
    let workspace = text
        .find("### The workspace root's AGENTS.md\n<INSTRUCTIONS>\nWorkspace rule.")
        .unwrap();
    assert!(user < workspace);
}

#[test]
fn unseen_holds_only_changed_prompts() {
    let live = context(&[], &[]);
    let full = unseen(&[], live.prompts(Path::new("/tmp/project")));
    assert_eq!(full.len(), 2);
    assert!(unseen(&full, live.prompts(Path::new("/tmp/project"))).is_empty());

    let [_, moved] = live.prompts(Path::new("/tmp/project/app"));
    assert_eq!(
        unseen(&full, live.prompts(Path::new("/tmp/project/app"))),
        [moved]
    );
}
