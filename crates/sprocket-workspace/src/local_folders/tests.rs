use std::{
    fs::{self, File},
    time::SystemTime,
};

use super::*;
use crate::test_support::temp_workspace_labeled;

fn add_repository(path: &Path, last_used: SystemTime) {
    fs::create_dir_all(path.join(".git")).expect("git dir");
    File::create(path.join(".git/index"))
        .and_then(|index| index.set_modified(last_used))
        .expect("git index");
}

fn names(entries: &[FilesystemBrowseEntry]) -> Vec<&str> {
    entries.iter().map(|entry| entry.name.as_str()).collect()
}

#[test]
fn finds_recent_repositories_first_and_keeps_other_folders_searchable() {
    let root = temp_workspace_labeled("sprocket-local-folders");
    let home = root.join("home");
    let now = SystemTime::now();
    add_repository(&home.join("older"), now - Duration::from_secs(60));
    fs::create_dir_all(home.join("older/src")).expect("repository contents");
    add_repository(&home.join("code/newer"), now);
    add_repository(&home.join("node_modules/dependency"), now);
    fs::create_dir_all(home.join("older-worktree/src")).expect("worktree");
    fs::write(home.join("older-worktree/.git"), "gitdir: ../older/.git").expect("git file");
    add_repository(&root.join("drive/beside"), now - Duration::from_secs(120));

    let found = find_folders_from(home, &[root.join("drive/attached")]);

    assert_eq!(names(&found.repositories), ["newer", "older", "beside"]);
    let mut folders = names(&found.folders);
    folders.sort_unstable();
    assert_eq!(folders, ["code", "older-worktree"]);

    fs::remove_dir_all(root).expect("cleanup");
}
