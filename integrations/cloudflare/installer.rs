use std::path::Path;
use std::sync::Arc;

use crate::managed_npm::{InstallScripts, ManagedNpmInstaller};
use crate::tool_install::PinnedTool;

pub(crate) fn new(data_dir: &Path, node: Arc<PinnedTool>) -> anyhow::Result<ManagedNpmInstaller> {
    ManagedNpmInstaller::new(
        data_dir,
        "wrangler",
        "bin/wrangler.js",
        include_str!("package.json"),
        include_str!("package-lock.json"),
        node,
        InstallScripts::Allow,
    )
}
