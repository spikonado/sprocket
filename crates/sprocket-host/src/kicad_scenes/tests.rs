use super::*;

#[tokio::test]
async fn keeps_the_drawn_files_and_refuses_paths_that_leave_the_workspace() {
    let parent = tempfile::tempdir().unwrap();
    let workspace = parent.path().join("work");
    std::fs::create_dir(&workspace).unwrap();
    let sheet = r#"(kicad_sch (version 20231120) (uuid "root"))"#;
    std::fs::write(workspace.join("root.kicad_sch"), sheet).unwrap();
    std::fs::write(workspace.join("root.kicad_pro"), "{}").unwrap();
    let scenes = KiCadScenes::default();

    let scene = scenes
        .schematic(workspace.clone(), "root.kicad_sch".to_owned())
        .await
        .unwrap();
    assert_eq!(
        scene.files,
        [
            ("root.kicad_pro".to_owned(), b"{}".to_vec()),
            ("root.kicad_sch".to_owned(), sheet.as_bytes().to_vec()),
        ]
    );

    let escaping = scenes
        .schematic(workspace, "../work/root.kicad_sch".to_owned())
        .await;
    assert!(escaping.is_err());
}
