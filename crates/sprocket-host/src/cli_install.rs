use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{Context, bail};
use futures::future::join_all;
use serde::Serialize;
use tokio::process::Command;

use crate::Host;

const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const INSTALL_ERROR_TAIL: usize = 600;
/// Each provider CLI's stable release, which a weekly workflow keeps current.
const PINNED_RELEASES: &str = include_str!("../../../providers/releases.json");

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Version(pub(crate) u32, pub(crate) u32, pub(crate) u32);

impl Version {
    /// Reads the first `x.y.z` word of `--version` output, such as `2.1.318 (Claude Code)`.
    fn parse(output: &str) -> Option<Self> {
        output.split_whitespace().find_map(|word| {
            let mut parts = word.split('.');
            let mut next = || parts.next()?.parse().ok();
            Some(Self(next()?, next()?, next()?))
        })
    }

    pub(crate) fn pinned(id: &str) -> Self {
        serde_json::from_str::<HashMap<&str, &str>>(PINNED_RELEASES)
            .ok()
            .and_then(|releases| Self::parse(releases.get(id)?))
            .unwrap_or_else(|| panic!("providers/releases.json pins no x.y.z version for {id}"))
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}.{}.{}", self.0, self.1, self.2)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InstallState {
    NotInstalled,
    Installing,
    Outdated,
    Installed,
}

pub(crate) struct InstallStatus {
    pub(crate) state: InstallState,
    pub(crate) version: Option<String>,
    pub(crate) error: Option<String>,
}

/// What the update bar needs about a provider CLI.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliUpdate {
    id: &'static str,
    name: &'static str,
    installing: bool,
    update_available: bool,
    error: Option<String>,
}

enum Activity {
    Idle,
    Installing,
    Failed(String),
}

pub(crate) struct Cli {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) command: &'static str,
    pub(crate) minimum_version: Version,
    pub(crate) pinned_version: Version,
    pub(crate) install_command: &'static str,
}

enum Detected {
    Usable(PathBuf, Version),
    Outdated(Version),
    Missing,
}

pub(crate) struct CliInstall {
    cli: Cli,
    activity: Mutex<Activity>,
}

impl CliInstall {
    pub(crate) fn new(cli: Cli) -> Arc<Self> {
        Arc::new(Self {
            cli,
            activity: Mutex::new(Activity::Idle),
        })
    }

    pub(crate) fn cli(&self) -> &Cli {
        &self.cli
    }

    fn activity(&self) -> MutexGuard<'_, Activity> {
        self.activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) async fn status(&self) -> InstallStatus {
        self.status_and_detected().await.0
    }

    async fn status_and_detected(&self) -> (InstallStatus, Detected) {
        let detected = self.detect().await;
        let (detected_state, version) = match &detected {
            Detected::Usable(_, version) => (InstallState::Installed, Some(*version)),
            Detected::Outdated(version) => (InstallState::Outdated, Some(*version)),
            Detected::Missing => (InstallState::NotInstalled, None),
        };
        let (state, error) = match &*self.activity() {
            Activity::Installing => (InstallState::Installing, None),
            Activity::Failed(error) => (detected_state, Some(error.clone())),
            Activity::Idle => (detected_state, None),
        };
        let status = InstallStatus {
            state,
            version: version.map(|version| version.to_string()),
            error,
        };
        (status, detected)
    }

    async fn update_status(&self) -> CliUpdate {
        let (status, detected) = self.status_and_detected().await;
        CliUpdate {
            id: self.cli.id,
            name: self.cli.name,
            installing: status.state == InstallState::Installing,
            update_available: self.behind_pin(&detected),
            error: status.error,
        }
    }

    fn behind_pin(&self, detected: &Detected) -> bool {
        match detected {
            Detected::Usable(_, version) | Detected::Outdated(version) => {
                *version < self.cli.pinned_version
            }
            Detected::Missing => false,
        }
    }

    pub(crate) fn start_install_or_update(self: &Arc<Self>) {
        {
            let mut activity = self.activity();
            if matches!(*activity, Activity::Installing) {
                return;
            }
            *activity = Activity::Installing;
        }
        let install = Arc::clone(self);
        tokio::spawn(async move {
            let outcome = match install.run_installer().await {
                Ok(()) => Activity::Idle,
                Err(error) => {
                    tracing::warn!("{} install failed: {error:#}", install.cli.name);
                    Activity::Failed(format!("{error:#}"))
                }
            };
            *install.activity() = outcome;
        });
    }

    pub(crate) async fn usable_executable(&self) -> anyhow::Result<PathBuf> {
        let Cli {
            name,
            minimum_version,
            ..
        } = &self.cli;
        match self.detect().await {
            Detected::Usable(path, _) => Ok(path),
            Detected::Outdated(version) => bail!(
                "{name} {version} is older than {minimum_version}, which Sprocket needs. Update it in Settings > Providers."
            ),
            Detected::Missing => {
                bail!(
                    "{name} isn't installed on this computer. Install it in Settings > Providers."
                )
            }
        }
    }

    async fn detect(&self) -> Detected {
        let mut newest_outdated = None;
        for candidate in candidates(self.cli.command) {
            let Some(version) = version_of(&candidate).await else {
                continue;
            };
            if version >= self.cli.minimum_version {
                return Detected::Usable(candidate, version);
            }
            newest_outdated = newest_outdated.max(Some(version));
        }
        newest_outdated.map_or(Detected::Missing, Detected::Outdated)
    }

    async fn run_installer(&self) -> anyhow::Result<()> {
        let Cli {
            name,
            pinned_version,
            install_command,
            ..
        } = &self.cli;
        let mut command = if cfg!(windows) {
            let mut command = Command::new("powershell");
            command.args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                *install_command,
            ]);
            command
        } else {
            let mut command = Command::new("bash");
            command.args(["-c", &format!("set -o pipefail; {install_command}")]);
            command
        };
        let output = tokio::time::timeout(
            INSTALL_TIMEOUT,
            command.stdin(Stdio::null()).kill_on_drop(true).output(),
        )
        .await
        .with_context(|| format!("The {name} installer didn't finish in 10 minutes."))?
        .with_context(|| format!("Couldn't start the {name} installer"))?;
        if !output.status.success() {
            let mut log = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if log.is_empty() {
                log = String::from_utf8_lossy(&output.stdout).trim().to_string();
            }
            bail!(
                "The {name} installer failed: {}",
                tail(&log, INSTALL_ERROR_TAIL)
            );
        }
        let detected = self.detect().await;
        match &detected {
            Detected::Usable(..) if !self.behind_pin(&detected) => Ok(()),
            // Another install earlier on `PATH`, such as Homebrew's, shadows the new one.
            Detected::Usable(path, version) => bail!(
                "The installer finished, but Sprocket still finds {name} {version} at {}. Update or remove that copy.",
                path.display()
            ),
            _ => bail!(
                "The installer finished, but Sprocket can't find {name} {pinned_version} or newer."
            ),
        }
    }
}

impl Host {
    fn provider_clis(&self) -> [&Arc<CliInstall>; 2] {
        [self.claude_code_cli.install(), self.muse_cli.install()]
    }

    pub async fn provider_cli_updates(&self) -> Vec<CliUpdate> {
        join_all(self.provider_clis().map(|cli| cli.update_status())).await
    }

    /// Reruns the official installer, which installs the stable release the pin follows.
    pub async fn start_provider_cli_update(&self, id: &str) -> anyhow::Result<CliUpdate> {
        let cli = self
            .provider_clis()
            .into_iter()
            .find(|cli| cli.cli.id == id)
            .with_context(|| format!("No provider CLI is called '{id}'."))?;
        cli.start_install_or_update();
        Ok(cli.update_status().await)
    }
}

/// `PATH`, then where the official installers put the launcher, since apps opened from a
/// desktop often get a `PATH` without it.
fn candidates(command: &str) -> Vec<PathBuf> {
    let name = format!("{command}{}", std::env::consts::EXE_SUFFIX);
    // Runs start the CLI from the workspace, where a relative entry names another file.
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| {
            std::env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .collect()
        })
        .unwrap_or_default();
    if let Some(home) = sprocket_workspace::home_dir() {
        dirs.push(home.join(".local").join("bin"));
    }
    if cfg!(target_os = "macos") {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    for candidate in dirs.into_iter().map(|dir| dir.join(&name)) {
        if candidate.is_file() && !candidates.contains(&candidate) {
            candidates.push(candidate);
        }
    }
    candidates
}

async fn version_of(executable: &Path) -> Option<Version> {
    let output = tokio::time::timeout(
        VERSION_TIMEOUT,
        Command::new(executable)
            .arg("--version")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    output
        .status
        .success()
        .then(|| Version::parse(&String::from_utf8_lossy(&output.stdout)))
        .flatten()
}

pub(crate) fn tail(text: &str, max: usize) -> &str {
    let mut start = text.len().saturating_sub(max);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

#[cfg(test)]
mod tests;
