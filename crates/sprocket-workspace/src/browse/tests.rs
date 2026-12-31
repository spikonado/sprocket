use std::fs;

use super::*;

fn temp_dir(name: &str) -> PathBuf {
    crate::test_support::temp_workspace_labeled(name)
}

#[test]
fn listing_succeeds_when_a_child_cannot_be_resolved() {
    let root = temp_dir("sprocket-browse-mixed");
    fs::create_dir(root.join("visible")).expect("visible dir");
    fs::write(root.join("notes.txt"), "hi").expect("file");

    #[cfg(unix)]
    std::os::unix::fs::symlink("missing", root.join("broken")).expect("dangling symlink");

    let result = browse_filesystem(&root.to_string_lossy()).expect("browse");
    let names: Vec<&str> = result
        .entries
        .iter()
        .map(|entry| entry.name.as_str())
        .collect();

    assert!(names.contains(&"visible"));
    assert!(!names.contains(&"notes.txt"));
    #[cfg(unix)]
    assert!(!names.contains(&"broken"));

    fs::remove_dir_all(root).expect("cleanup");
}

#[test]
fn filesystem_root_can_be_browsed() {
    let result = browse_filesystem("/").expect("browse root");
    assert!(!result.entries.is_empty());
}

#[test]
fn parses_windows_logical_drive_mask() {
    assert_eq!(drive_letters_from_mask(0b1101), vec!['A', 'C', 'D']);
}

#[test]
fn detects_windows_volume_list_query() {
    assert!(is_windows_volume_list_query("/"));
    assert!(is_windows_volume_list_query("\\"));
    assert!(!is_windows_volume_list_query("//server/share"));
    assert!(!is_windows_volume_list_query(r"D:\"));
}
