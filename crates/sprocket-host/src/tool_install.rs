use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use anyhow::{Context, bail, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const LOCK_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// A child process holds a copy of our lease's lock between its fork and exec, so a lease we
/// just dropped can look held for a moment.
const RELEASED_LEASE_GRACE: Duration = Duration::from_secs(1);
pub(crate) const INSTALL_LOCK: &str = "install.lock";
pub(crate) const LEASE_LOCK: &str = "in-use.lock";
const TOMBSTONE_SUFFIX: &str = ".removing";

pub(crate) type Unpack = fn(verified_download: &Path, empty_dir: &Path) -> anyhow::Result<()>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ToolInstall {
    NotInstalled,
    Installing,
    Installed,
    Failed { error: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SoftwareState {
    NotInstalled,
    Installing,
    Installed,
    UpdateAvailable,
    Retry { error: String },
}

impl SoftwareState {
    pub fn is_available(&self) -> bool {
        matches!(self, Self::Installed | Self::UpdateAvailable)
    }
}

impl From<SoftwareState> for ToolInstall {
    fn from(state: SoftwareState) -> Self {
        match state {
            SoftwareState::NotInstalled => Self::NotInstalled,
            SoftwareState::Installing => Self::Installing,
            SoftwareState::Installed | SoftwareState::UpdateAvailable => Self::Installed,
            SoftwareState::Retry { error } => Self::Failed { error },
        }
    }
}

#[derive(Clone, Default)]
pub(crate) enum Activity {
    #[default]
    Idle,
    Installing,
    Failed(String),
}

/// Runs a user-managed install's installs and uninstalls one at a time, and remembers the
/// last failure until the next attempt.
#[derive(Default)]
pub(crate) struct Lifecycle {
    operation: Mutex<()>,
    activity: std::sync::Mutex<Activity>,
}

impl Lifecycle {
    pub(crate) fn activity(&self) -> Activity {
        self.activity
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn set(&self, activity: Activity) {
        *self.activity.lock().unwrap_or_else(PoisonError::into_inner) = activity;
    }

    pub(crate) async fn run(
        &self,
        operation: impl Future<Output = anyhow::Result<()>>,
    ) -> anyhow::Result<()> {
        let _operation = self.operation.lock().await;
        self.set(Activity::Installing);
        let result = operation.await;
        self.set(match &result {
            Ok(()) => Activity::Idle,
            Err(error) => Activity::Failed(format!("{error:#}")),
        });
        result
    }
}

struct PinnedRelease {
    name: &'static str,
    unpack: Unpack,
    tool_dir: PathBuf,
    release: Release,
    client: reqwest::Client,
    lease: Mutex<Option<File>>,
}

impl PinnedRelease {
    fn new(
        data_dir: &Path,
        name: &'static str,
        releases_json: &str,
        unpack: Unpack,
    ) -> anyhow::Result<Self> {
        Ok(Self {
            name,
            unpack,
            tool_dir: data_dir.join("tools").join(name),
            release: serde_json::from_str(releases_json)?,
            client: download_client()?,
            lease: Mutex::new(None),
        })
    }

    fn version_dir(&self) -> PathBuf {
        self.tool_dir.join(&self.release.version)
    }

    async fn install(&self, is_complete: impl Fn(&Path) -> bool) -> anyhow::Result<()> {
        let name = self.name;
        let asset = self
            .release
            .platforms
            .get(release_platform()?)
            .with_context(|| format!("missing pinned {name} release"))?;
        let version_dir = self.version_dir();
        let bin = version_dir.join("bin");
        tokio::fs::create_dir_all(&version_dir).await?;
        let _lock = acquire_lock(version_dir.join(INSTALL_LOCK)).await?;
        if !is_complete(&version_dir) {
            if bin.exists() {
                tokio::fs::remove_dir_all(&bin).await?;
            }
            let download = version_dir.join("download");
            download_atomic(&self.client, &asset.url, &asset.checksum, &download).await?;
            let (staging_parent, unpack) = (version_dir.clone(), self.unpack);
            tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                let staging = tempfile::tempdir_in(staging_parent)?;
                unpack(&download, staging.path())?;
                std::fs::rename(staging.path(), &bin)?;
                std::fs::remove_file(&download)?;
                Ok(())
            })
            .await??;
        }
        lease_version(&self.lease, &version_dir).await?;
        let tool_dir = self.tool_dir.clone();
        let current = self.release.version.clone();
        if let Err(error) =
            tokio::task::spawn_blocking(move || prune_versions(&tool_dir, &current)).await
        {
            tracing::warn!("Old {name} cleanup failed: {error}");
        }
        Ok(())
    }
}

/// A tool the host installs at startup and keeps at its pinned version.
pub(crate) struct PinnedTool {
    pinned: PinnedRelease,
    ready: Mutex<bool>,
    failure: std::sync::Mutex<Option<String>>,
}

impl PinnedTool {
    pub(crate) fn new(
        data_dir: &Path,
        name: &'static str,
        releases_json: &str,
        unpack: Unpack,
    ) -> anyhow::Result<Self> {
        Ok(Self {
            pinned: PinnedRelease::new(data_dir, name, releases_json, unpack)?,
            ready: Mutex::new(false),
            failure: std::sync::Mutex::new(None),
        })
    }

    pub fn prepare(self: &Arc<Self>) {
        self.set_failure(None);
        let tool = Arc::clone(self);
        tokio::spawn(async move {
            let failure = tool.ensure_installed().await.err().map(|error| {
                tracing::warn!("{} setup failed: {error:#}", tool.pinned.name);
                format!("{error:#}")
            });
            tool.set_failure(failure);
        });
    }

    /// Kept for `install_state` until the next attempt.
    fn set_failure(&self, failure: Option<String>) {
        *self.lock_failure() = failure;
    }

    pub(crate) async fn install_state(&self) -> ToolInstall {
        let failure = self.lock_failure().clone();
        if let Some(error) = failure {
            return ToolInstall::Failed { error };
        }
        if is_dir(&self.bin_dir()).await {
            ToolInstall::Installed
        } else {
            ToolInstall::Installing
        }
    }

    fn lock_failure(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.failure
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn version(&self) -> &str {
        &self.pinned.release.version
    }

    pub(crate) fn version_dir(&self) -> PathBuf {
        self.pinned.version_dir()
    }

    pub fn bin_dir(&self) -> PathBuf {
        self.version_dir().join("bin")
    }

    pub(crate) fn client(&self) -> &reqwest::Client {
        &self.pinned.client
    }

    pub(crate) async fn ensure_installed(&self) -> anyhow::Result<()> {
        let mut ready = self.ready.lock().await;
        if *ready && is_dir(&self.bin_dir()).await {
            return Ok(());
        }
        self.pinned
            .install(|version_dir| version_dir.join("bin").is_dir())
            .await?;
        *ready = true;
        Ok(())
    }
}

/// An integration's tool, which the user installs, updates, and removes from Settings.
pub(crate) struct IntegrationTool {
    pinned: PinnedRelease,
    executable: String,
    lifecycle: Lifecycle,
}

impl IntegrationTool {
    pub(crate) fn new(
        data_dir: &Path,
        name: &'static str,
        releases_json: &str,
        unpack: Unpack,
    ) -> anyhow::Result<Self> {
        Self::new_with_executable(
            data_dir,
            name,
            releases_json,
            unpack,
            &format!("{name}{}", std::env::consts::EXE_SUFFIX),
        )
    }

    pub(crate) fn new_with_executable(
        data_dir: &Path,
        name: &'static str,
        releases_json: &str,
        unpack: Unpack,
        executable: &str,
    ) -> anyhow::Result<Self> {
        Ok(Self {
            pinned: PinnedRelease::new(data_dir, name, releases_json, unpack)?,
            executable: executable.to_owned(),
            lifecycle: Lifecycle::default(),
        })
    }

    pub fn bin_dir(&self) -> PathBuf {
        self.installed_version()
            .map_or_else(
                || self.pinned.version_dir(),
                |version| self.pinned.tool_dir.join(version),
            )
            .join("bin")
    }

    pub(crate) fn installed_version(&self) -> Option<String> {
        if !matches!(self.lifecycle.activity(), Activity::Idle) {
            return None;
        }
        if self.has_bin(&self.pinned.version_dir()) {
            return Some(self.pinned.release.version.clone());
        }
        newest_version(
            std::fs::read_dir(&self.pinned.tool_dir)
                .ok()?
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .filter_map(|entry| {
                    let version = entry.file_name().into_string().ok()?;
                    (is_version(&version) && self.has_bin(&entry.path())).then_some(version)
                }),
        )
    }

    fn has_bin(&self, version_dir: &Path) -> bool {
        std::fs::symlink_metadata(version_dir).is_ok_and(|metadata| metadata.file_type().is_dir())
            && version_dir.join("bin").join(&self.executable).is_file()
    }

    pub(crate) fn software_state(&self) -> SoftwareState {
        match self.lifecycle.activity() {
            Activity::Installing => return SoftwareState::Installing,
            Activity::Failed(error) => return SoftwareState::Retry { error },
            Activity::Idle => {}
        }
        match self.installed_version() {
            None => SoftwareState::NotInstalled,
            Some(version) if version == self.pinned.release.version => SoftwareState::Installed,
            Some(_) => SoftwareState::UpdateAvailable,
        }
    }

    pub(crate) async fn install_or_update(&self) -> anyhow::Result<()> {
        self.install_or_update_with(async { Ok(()) }).await
    }

    pub(crate) async fn install_or_update_with(
        &self,
        prepare: impl Future<Output = anyhow::Result<()>>,
    ) -> anyhow::Result<()> {
        self.lifecycle
            .run(async {
                prepare.await?;
                tokio::fs::create_dir_all(&self.pinned.tool_dir).await?;
                let _lock = acquire_lock(self.pinned.tool_dir.join(INSTALL_LOCK)).await?;
                self.pinned.lease.lock().await.take();
                let Err(error) = self.pinned.install(|dir| self.has_bin(dir)).await else {
                    return Ok(());
                };
                match self.remove_owned_contents().await {
                    Ok(()) => Err(error),
                    Err(cleanup) => Err(error.context(format!("Cleanup failed: {cleanup:#}"))),
                }
            })
            .await
    }

    pub(crate) async fn uninstall(&self) -> anyhow::Result<()> {
        self.lifecycle
            .run(async {
                if !tokio::fs::try_exists(&self.pinned.tool_dir).await? {
                    return Ok(());
                }
                let _lock = acquire_lock(self.pinned.tool_dir.join(INSTALL_LOCK)).await?;
                self.pinned.lease.lock().await.take();
                self.remove_owned_contents().await
            })
            .await
    }

    async fn remove_owned_contents(&self) -> anyhow::Result<()> {
        let root = self.pinned.tool_dir.clone();
        tokio::task::spawn_blocking(move || remove_owned_contents(&root)).await??;
        Ok(())
    }
}

pub(crate) fn release_platform() -> anyhow::Result<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Ok("darwin-arm64"),
        ("macos", "x86_64") => Ok("darwin-x64"),
        ("linux", "aarch64") => Ok("linux-arm64"),
        ("linux", "x86_64") => Ok("linux-x64"),
        ("windows", "aarch64") => Ok("win32-arm64"),
        ("windows", "x86_64") => Ok("win32-x64"),
        (os, arch) => bail!("No pinned release for {os}/{arch}"),
    }
}

pub(crate) async fn is_dir(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .is_ok_and(|metadata| metadata.is_dir())
}

#[derive(Deserialize)]
struct Release {
    version: String,
    platforms: BTreeMap<String, Asset>,
}

#[derive(Deserialize)]
pub(crate) struct Asset {
    pub url: String,
    #[serde(flatten)]
    pub checksum: Checksum,
}

#[derive(Deserialize)]
pub(crate) struct Checksum {
    pub bytes: u64,
    pub sha256: String,
}

fn download_client() -> anyhow::Result<reqwest::Client> {
    Ok(client_builder().timeout(DOWNLOAD_TIMEOUT).build()?)
}

pub(crate) fn large_download_client() -> anyhow::Result<reqwest::Client> {
    Ok(client_builder().read_timeout(READ_TIMEOUT).build()?)
}

fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(concat!("sprocket/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(30))
}

pub(crate) fn prepend_path(
    environment: Vec<(OsString, OsString)>,
    directories: impl IntoIterator<Item = PathBuf>,
) -> Vec<(OsString, OsString)> {
    rewrite_path(environment, |inherited| {
        directories.into_iter().chain(inherited).collect()
    })
}

/// Puts `directories` after the `PATH` so the user's own tools win, but moves Windows'
/// Microsoft Store aliases last, since their `python` only opens the Store.
pub(crate) fn append_path(
    environment: Vec<(OsString, OsString)>,
    directories: impl IntoIterator<Item = PathBuf>,
) -> Vec<(OsString, OsString)> {
    rewrite_path(environment, |paths| {
        let (store_aliases, mut paths): (Vec<_>, Vec<_>) =
            paths.into_iter().partition(|path| is_store_aliases(path));
        paths.extend(directories);
        paths.extend(store_aliases);
        paths
    })
}

fn is_store_aliases(path: &Path) -> bool {
    cfg!(windows)
        && path
            .to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase()
            .trim_end_matches('\\')
            .ends_with(r"microsoft\windowsapps")
}

fn rewrite_path(
    mut environment: Vec<(OsString, OsString)>,
    rewrite: impl FnOnce(Vec<PathBuf>) -> Vec<PathBuf>,
) -> Vec<(OsString, OsString)> {
    let inherited = environment
        .iter()
        .position(|(key, _)| key == "PATH")
        .map(|index| environment.remove(index).1)
        .or_else(|| std::env::var_os("PATH"));
    let paths = inherited
        .as_deref()
        .map(|path| std::env::split_paths(path).collect())
        .unwrap_or_default();
    match std::env::join_paths(rewrite(paths)) {
        Ok(path) => environment.push(("PATH".into(), path)),
        Err(error) => {
            tracing::warn!("Couldn't extend PATH: {error}");
            environment.extend(inherited.map(|path| ("PATH".into(), path)));
        }
    }
    environment
}

pub(crate) fn set_executable(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

const MAX_ZIP_UNCOMPRESSED: u128 = 256 * 1024 * 1024;

pub(crate) fn open_zip(path: &Path) -> anyhow::Result<zip::ZipArchive<File>> {
    let archive = zip::ZipArchive::new(File::open(path)?)?;
    let size = archive
        .decompressed_size()
        .context("zip uncompressed size is unknown")?;
    ensure!(
        size <= MAX_ZIP_UNCOMPRESSED,
        "zip uncompressed size {size} exceeds {MAX_ZIP_UNCOMPRESSED}"
    );
    Ok(archive)
}

pub(crate) fn open_lock_file(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
}

pub(crate) async fn acquire_lock(path: PathBuf) -> anyhow::Result<File> {
    let file = tokio::task::spawn_blocking(move || open_lock_file(&path)).await??;
    let deadline = tokio::time::Instant::now() + LOCK_TIMEOUT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(std::fs::TryLockError::WouldBlock) => {
                ensure!(
                    tokio::time::Instant::now() < deadline,
                    "Tool installation lock timed out; retry setup"
                );
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
        }
    }
}

async fn lease_version(lease: &Mutex<Option<File>>, version_dir: &Path) -> anyhow::Result<()> {
    let mut lease = lease.lock().await;
    *lease = Some(shared_lease(version_dir).await?);
    Ok(())
}

pub(crate) async fn shared_lease(directory: &Path) -> anyhow::Result<File> {
    let path = directory.join(LEASE_LOCK);
    tokio::task::spawn_blocking(move || -> std::io::Result<File> {
        let file = open_lock_file(&path)?;
        file.lock_shared()?;
        Ok(file)
    })
    .await?
    .map_err(Into::into)
}

pub(crate) fn prune_versions(tool_dir: &Path, current: &str) {
    let entries = match std::fs::read_dir(tool_dir) {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!("Couldn't list {}: {error}", tool_dir.display());
            return;
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !entry.file_type().is_ok_and(|file_type| file_type.is_dir()) {
            continue;
        }
        let result = if is_tombstone(&name) {
            std::fs::remove_dir_all(&path)
        } else if name != current && is_version(&name) {
            remove_version(tool_dir, &name, &path)
        } else {
            continue;
        };
        if let Err(error) = result {
            tracing::warn!("Couldn't remove {}: {error}", path.display());
        }
    }
}

pub(crate) fn remove_version(tool_dir: &Path, name: &str, path: &Path) -> std::io::Result<()> {
    remove_version_with_policy(tool_dir, name, path, false)
}

fn remove_version_with_policy(
    tool_dir: &Path,
    name: &str,
    path: &Path,
    strict: bool,
) -> std::io::Result<()> {
    let mut locks = Vec::new();
    let deadline = std::time::Instant::now() + RELEASED_LEASE_GRACE;
    for lock in [INSTALL_LOCK, LEASE_LOCK] {
        let file = open_lock_file(&path.join(lock))?;
        loop {
            match file.try_lock() {
                Ok(()) => break,
                Err(std::fs::TryLockError::WouldBlock) => {
                    if !strict {
                        tracing::info!("Keeping {} while it is in use", path.display());
                        return Ok(());
                    }
                    if std::time::Instant::now() >= deadline {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::WouldBlock,
                            format!("{} is still in use", path.display()),
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(std::fs::TryLockError::Error(error)) => return Err(error),
            }
        }
        locks.push(file);
    }
    // Windows refuses the rename while files inside are open, including running
    // executables and our own locks; on Unix, running processes keep their unlinked files.
    let tombstone = tool_dir.join(format!(".{name}.{}{TOMBSTONE_SUFFIX}", std::process::id()));
    #[cfg(windows)]
    drop(locks);
    std::fs::rename(path, &tombstone)?;
    #[cfg(not(windows))]
    drop(locks);
    std::fs::remove_dir_all(tombstone)
}

pub(crate) fn remove_owned_contents(root: &Path) -> anyhow::Result<()> {
    let mut failure = None;
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_name() == INSTALL_LOCK || entry.file_name() == LEASE_LOCK {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let result = if entry.file_type()?.is_dir() {
            if is_version(&name) {
                remove_version_with_policy(root, &name, &path, true)
            } else {
                std::fs::remove_dir_all(&path)
            }
        } else {
            std::fs::remove_file(&path)
        };
        if let Err(error) = result {
            failure.get_or_insert(error);
        }
    }
    failure.map_or(Ok(()), |error| Err(error.into()))
}

pub(crate) fn is_tombstone(name: &str) -> bool {
    name.starts_with('.') && name.ends_with(TOMBSTONE_SUFFIX)
}

pub(crate) fn is_version(name: &str) -> bool {
    let name = name.strip_prefix('v').unwrap_or(name);
    name.starts_with(|character: char| character.is_ascii_digit())
        && name.contains('.')
        && name.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '+')
        })
}

pub(crate) fn newest_version(versions: impl IntoIterator<Item = String>) -> Option<String> {
    versions.into_iter().max_by_key(|version| {
        version
            .trim_start_matches('v')
            .split(['.', '-', '+'])
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect::<Vec<_>>()
    })
}

pub(crate) async fn download_atomic(
    client: &reqwest::Client,
    url: &str,
    checksum: &Checksum,
    destination: &Path,
) -> anyhow::Result<()> {
    let parent = destination.parent().context("install path has no parent")?;
    let temporary = tempfile::NamedTempFile::new_in(parent)?;
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(temporary.path())
        .await?;
    let mut response = client.get(url).send().await?.error_for_status()?;
    if let Some(length) = response.content_length() {
        ensure!(
            length == checksum.bytes,
            "Pinned release size mismatch for {url}"
        );
    }
    let mut hash = Sha256::new();
    let mut downloaded = 0u64;
    while let Some(chunk) = response.chunk().await? {
        downloaded += chunk.len() as u64;
        ensure!(
            downloaded <= checksum.bytes,
            "Pinned release exceeds expected size for {url}"
        );
        hash.update(&chunk);
        file.write_all(&chunk).await?;
    }
    ensure!(
        downloaded == checksum.bytes,
        "Incomplete pinned release download for {url}"
    );
    ensure!(
        hex::encode(hash.finalize()) == checksum.sha256,
        "Pinned release SHA256 mismatch for {url}"
    );
    file.flush().await?;
    drop(file);
    let destination = destination.to_owned();
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        temporary.as_file().sync_all()?;
        temporary
            .persist(&destination)
            .context("publish verified download")?;
        #[cfg(unix)]
        File::open(destination.parent().context("install path has no parent")?)?.sync_all()?;
        Ok(())
    })
    .await??;
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;
