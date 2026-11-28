#[path = "installer/launchers.rs"]
mod launchers;
#[path = "installer/unpack.rs"]
mod unpack;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io;
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use anyhow::{Context, ensure};
use futures::FutureExt;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::kicad_cache::KiCadCache;
use crate::python_install::PythonTools;
use crate::tool_install::{
    Asset, INSTALL_LOCK, SoftwareState, acquire_lock, download_atomic, is_tombstone, is_version,
    large_download_client, open_lock_file, release_platform, remove_owned_contents,
};

/// The connector releases separately from Sprocket, and `main` pins its latest release.
/// Setting this variable to a branch installs that branch's pin, to try a release before it merges.
const REF_VARIABLE: &str = "SPROCKET_KICAD_CONNECTOR_REF";
const COMMITS_URL: &str = "https://api.github.com/repos/spikonado/sprocket/commits";
const FILES_URL: &str = "https://raw.githubusercontent.com/spikonado/sprocket";
const TOOL_DIR: &str = "tools/kicad";
const RELEASES_FILE: &str = "releases.json";
const REQUIREMENTS_FILE: &str = "requirements.txt";
const KIPY_API_FILE: &str = "kipy-api.py";
const KICAD_VIEW_FILE: &str = "kicad-view.py";
const CHECK_TTL: Duration = Duration::from_secs(60 * 60);
const FAILED_CHECK_TTL: Duration = Duration::from_secs(5 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
const FONTS_CONF_FILE: &str = "fonts.conf";
const HOST_FONTCONFIG_DIR: &str = "/etc/fonts";
const LIBRARIES_FILE: &str = "libraries-dir";
const ROUTING_TOOLS_DIR: &str = "routing-tools";
/// KiCad doesn't read this name, so a KiCad started from an agent's shell keeps its own paths.
const LIBRARIES_VARIABLE: &str = "SPROCKET_KICAD_LIBRARIES";
const ROUTING_TOOLS_VARIABLE: &str = "SPROCKET_KICAD_ROUTING_TOOLS";
const NAME: &str = "KiCad";
const STAGING_PREFIX: &str = ".staging-";
const LAUNCHER_DIR: &str = "bin";
const CONFIG_DIR: &str = "config";
const CONFIG_VARIABLE: &str = "KICAD_CONFIG_HOME";
const KICAD_VERSION_FILE: &str = "kicad-version";
const REQUIRED_FREE_BYTES: u64 = 10 << 30;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const LIB_TABLES: [&str; 2] = ["fp-lib-table", "sym-lib-table"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectorState {
    NotInstalled,
    Installing,
    Failed,
    Installed,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorStatus {
    pub id: &'static str,
    pub name: &'static str,
    pub state: ConnectorState,
    pub error: Option<String>,
    pub update_available: bool,
    pub kicad_version: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    version: String,
    kicad: KiCadBuild,
    platforms: BTreeMap<String, Asset>,
    kipy: Asset,
    routing_tools: RoutingTools,
}

#[derive(Deserialize)]
struct KiCadBuild {
    version: String,
}

#[derive(Deserialize)]
struct RoutingTools {
    platforms: BTreeMap<String, Asset>,
}

struct Latest {
    version: String,
    commit: String,
    release: Release,
}

struct Check {
    at: Instant,
    latest: Result<Arc<Latest>, String>,
}

#[derive(Deserialize)]
struct Commit {
    sha: String,
}

enum Activity {
    Idle,
    Installing,
    Failed(String),
}

pub struct KiCadConnector {
    root: PathBuf,
    python: Arc<PythonTools>,
    client: reqwest::Client,
    activity: Mutex<Activity>,
    lifecycle: Arc<tokio::sync::Mutex<()>>,
    check: tokio::sync::Mutex<Option<Check>>,
    /// A board's export loads every component's STEP model, which takes seconds of CPU and
    /// hundreds of MB, so boards export one at a time.
    board_exports: tokio::sync::Semaphore,
    models: KiCadCache,
}

impl KiCadConnector {
    pub(crate) fn new(data_dir: &Path, python: Arc<PythonTools>) -> anyhow::Result<Self> {
        Ok(Self {
            root: data_dir.join("connectors").join("kicad"),
            python,
            client: large_download_client()?,
            activity: Mutex::new(Activity::Idle),
            lifecycle: Arc::new(tokio::sync::Mutex::new(())),
            check: tokio::sync::Mutex::new(None),
            board_exports: tokio::sync::Semaphore::new(1),
            models: KiCadCache::default(),
        })
    }

    pub(crate) fn prepare(&self) {
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(error) = repair_unless_installing(&root) {
                tracing::warn!("KiCad cleanup failed: {error}");
            }
        });
    }

    pub async fn status(&self) -> ConnectorStatus {
        let software = self.software_state().await;
        let kicad_version = self.kicad_version();
        let update_available = matches!(software, SoftwareState::UpdateAvailable);
        let (state, error) = match software {
            SoftwareState::NotInstalled => (ConnectorState::NotInstalled, None),
            SoftwareState::Installing => (ConnectorState::Installing, None),
            SoftwareState::Retry { error } => (ConnectorState::Failed, Some(error)),
            SoftwareState::Installed | SoftwareState::UpdateAvailable => {
                (ConnectorState::Installed, None)
            }
        };
        ConnectorStatus {
            id: "kicad",
            name: NAME,
            update_available,
            state,
            error,
            kicad_version,
        }
    }

    pub async fn software_state(&self) -> SoftwareState {
        let state = self.software_state_from(None);
        if !matches!(state, SoftwareState::Installed) {
            return state;
        }
        let latest = self.latest(false).await.ok();
        self.software_state_from(latest.as_deref())
    }

    fn software_state_from(&self, latest: Option<&Latest>) -> SoftwareState {
        match &*self.activity() {
            Activity::Installing => SoftwareState::Installing,
            Activity::Failed(error) => SoftwareState::Retry {
                error: error.clone(),
            },
            Activity::Idle => match installed_version(&self.root) {
                None => SoftwareState::NotInstalled,
                Some(installed) if latest.is_some_and(|latest| installed != latest.version) => {
                    SoftwareState::UpdateAvailable
                }
                Some(_) => SoftwareState::Installed,
            },
        }
    }

    async fn latest(&self, refresh: bool) -> anyhow::Result<Arc<Latest>> {
        let mut check = self.check.lock().await;
        if !refresh && let Some(check) = &*check {
            let ttl = if check.latest.is_ok() {
                CHECK_TTL
            } else {
                FAILED_CHECK_TTL
            };
            if check.at.elapsed() < ttl {
                return check.latest.clone().map_err(anyhow::Error::msg);
            }
        }
        let latest = tokio::time::timeout(CHECK_TIMEOUT, self.fetch_latest())
            .await
            .unwrap_or_else(|_| Err(anyhow::anyhow!("timed out")))
            .map(Arc::new)
            .map_err(|error| format!("Couldn't check for KiCad connector updates: {error:#}"));
        *check = Some(Check {
            at: Instant::now(),
            latest: latest.clone(),
        });
        latest.map_err(anyhow::Error::msg)
    }

    async fn fetch_latest(&self) -> anyhow::Result<Latest> {
        let reference = std::env::var(REF_VARIABLE).unwrap_or_else(|_| "main".into());
        // The scripts and requirements must come from the commit that released the pin, since
        // later commits can change them before the next release.
        let commits = self
            .fetch_text(&format!(
                "{COMMITS_URL}?sha={reference}&path={TOOL_DIR}/{RELEASES_FILE}&per_page=1"
            ))
            .await?;
        let commits: Vec<Commit> = serde_json::from_str(&commits)?;
        let commit = commits
            .into_iter()
            .next()
            .context("GitHub found no KiCad connector release")?
            .sha;
        let release: Release =
            serde_json::from_str(&self.fetch_file(&commit, RELEASES_FILE).await?)?;
        Ok(Latest {
            version: format!("v{}", release.version),
            commit,
            release,
        })
    }

    async fn fetch_file(&self, commit: &str, name: &str) -> anyhow::Result<String> {
        self.fetch_text(&format!("{FILES_URL}/{commit}/{TOOL_DIR}/{name}"))
            .await
    }

    async fn fetch_text(&self, url: &str) -> anyhow::Result<String> {
        Ok(self
            .client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?)
    }

    pub fn start_install_or_update(self: &Arc<Self>) {
        let Ok(operation) = Arc::clone(&self.lifecycle).try_lock_owned() else {
            return;
        };
        *self.activity() = Activity::Installing;
        let connector = Arc::clone(self);
        tokio::spawn(async move {
            let _operation = operation;
            if let Err(error) = connector.install().await {
                tracing::warn!("KiCad install failed: {error}");
            }
        });
    }

    pub async fn install_or_update(&self) -> anyhow::Result<()> {
        let _operation = self.lifecycle.lock().await;
        self.install().await
    }

    async fn install(&self) -> anyhow::Result<()> {
        *self.activity() = Activity::Installing;
        let result = async {
            tokio::fs::create_dir_all(&self.root).await?;
            let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
            let result = AssertUnwindSafe(self.install_latest())
                .catch_unwind()
                .await
                .unwrap_or_else(|_| Err(anyhow::anyhow!("KiCad install panicked")));
            match result {
                Ok(()) => Ok(()),
                Err(error) => match self.remove_owned_contents().await {
                    Ok(()) => Err(error),
                    Err(cleanup) => {
                        Err(error.context(format!("KiCad cleanup failed: {cleanup:#}")))
                    }
                },
            }
        }
        .await;
        self.finish_activity(&result);
        result
    }

    pub async fn uninstall(&self) -> anyhow::Result<()> {
        let _operation = self.lifecycle.lock().await;
        *self.activity() = Activity::Installing;
        let result = async {
            if !self.root.try_exists()? {
                return Ok(());
            }
            let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
            self.remove_owned_contents().await
        }
        .await;
        self.finish_activity(&result);
        result
    }

    async fn remove_owned_contents(&self) -> anyhow::Result<()> {
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || remove_owned_contents(&root))
            .await?
            .context("Couldn't remove KiCad connector files. Close KiCad and retry.")
    }

    fn finish_activity(&self, result: &anyhow::Result<()>) {
        *self.activity() = match result {
            Ok(()) => Activity::Idle,
            Err(error) => Activity::Failed(format!("{error:#}")),
        };
    }

    pub fn installed_version(&self) -> Option<String> {
        if matches!(*self.activity(), Activity::Idle) {
            installed_version(&self.root)
        } else {
            None
        }
    }

    pub fn installed(&self) -> Option<String> {
        let dir = self.installed_version()?;
        let kicad = installed_kicad_version(&self.root, &dir)?;
        Some(format!("{NAME} connector {dir} ({NAME} {kicad})"))
    }

    pub fn kicad_version(&self) -> Option<String> {
        self.installed_version()
            .as_deref()
            .and_then(|dir| installed_kicad_version(&self.root, dir))
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.root.join(LAUNCHER_DIR)
    }

    pub async fn export_models(
        &self,
        board: sprocket_workspace::WorkspaceBytes,
    ) -> anyhow::Result<Option<Arc<[u8]>>> {
        let path = board.path;
        let reduced =
            tokio::task::spawn_blocking(move || sprocket_kicad::pcb_models_board(&board.bytes))
                .await??;
        let Some(reduced) = reduced else {
            return Ok(None);
        };
        match self.models.get(&path, &reduced.key) {
            Some(bytes) => Ok(Some(bytes)),
            None => self.export_models_glb(path, &reduced).await.map(Some),
        }
    }

    async fn export_models_glb(
        &self,
        path: PathBuf,
        reduced: &sprocket_kicad::ModelsBoard,
    ) -> anyhow::Result<Arc<[u8]>> {
        let _permit = self.board_exports.acquire().await?;
        if let Some(bytes) = self.models.get(&path, &reduced.key) {
            return Ok(bytes);
        }
        let cli = self.bin_dir().join(format!(
            "kicad-cli{}",
            if cfg!(windows) { ".cmd" } else { "" }
        ));
        ensure!(
            cli.is_file(),
            "Install the KiCad connector in Settings to show component models."
        );
        let temporary = tempfile::tempdir()?;
        let filename = path.file_name().context("the board has no file name")?;
        let input = temporary.path().join(filename);
        let project_dir = path.parent().context("the board has no directory")?;
        tokio::fs::write(&input, reduced.text_in(&project_dir.to_string_lossy())).await?;
        let project = path.with_extension("kicad_pro");
        match tokio::fs::copy(&project, input.with_extension("kicad_pro")).await {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).with_context(|| format!("copying {}", project.display()));
            }
        }
        let output = temporary.path().join("models.glb");
        run_checked(
            "KiCad's 3D export",
            Command::new(cli)
                .args([
                    "pcb",
                    "export",
                    "glb",
                    "--force",
                    "--no-board-body",
                    "--user-origin",
                    "0x0mm",
                    "--output",
                ])
                .arg(&output)
                .arg(&input),
        )
        .await?;
        let bytes: Arc<[u8]> = tokio::fs::read(output).await?.into();
        self.models
            .insert(path, reduced.key.clone(), Arc::clone(&bytes));
        Ok(bytes)
    }

    pub(crate) fn environment(&self) -> Vec<(OsString, OsString)> {
        let Some(dir) = self.installed_version() else {
            return Vec::new();
        };
        let dir = self.root.join(dir);
        let mut environment = Vec::new();
        let config = dir.join(CONFIG_DIR);
        if config.is_dir() {
            environment.push((CONFIG_VARIABLE.into(), config.into()));
        }
        if let Ok(libraries) = fs::read_to_string(dir.join(LIBRARIES_FILE)) {
            environment.push((LIBRARIES_VARIABLE.into(), libraries.trim().into()));
        }
        let routing_tools = dir.join(ROUTING_TOOLS_DIR);
        if routing_tools.is_dir() {
            environment.push((ROUTING_TOOLS_VARIABLE.into(), routing_tools.into()));
        }
        environment
    }

    fn activity(&self) -> MutexGuard<'_, Activity> {
        self.activity.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn install_latest(&self) -> anyhow::Result<()> {
        let latest = self.latest(true).await?;
        let version_dir = self.root.join(&latest.version);
        if !ready_version(&version_dir) || !version_dir.join(CONFIG_DIR).is_dir() {
            self.remove_owned_contents().await?;
            let staging = tempfile::Builder::new()
                .prefix(STAGING_PREFIX)
                .tempdir_in(&self.root)?;
            let published = match self.stage(&latest, staging.path(), &version_dir).await {
                Ok(()) => tokio::fs::rename(staging.path(), &version_dir)
                    .await
                    .map_err(anyhow::Error::from),
                Err(error) => Err(error),
            };
            tokio::task::spawn_blocking(move || drop(staging)).await?;
            published?;
        }
        let (root, current) = (self.root.clone(), latest.version.clone());
        tokio::task::spawn_blocking(move || sync_launchers(&root, Some(&current))).await??;
        Ok(())
    }

    async fn stage(
        &self,
        latest: &Latest,
        staging: &Path,
        version_dir: &Path,
    ) -> anyhow::Result<()> {
        let release = &latest.release;
        self.python
            .ensure_installed()
            .await
            .context("Python setup failed")?;
        let user_kicad = find_user_kicad(&self.root).await;
        let (cli, published_cli) = match &user_kicad {
            Some(cli) => (cli.clone(), cli.clone()),
            None => {
                self.download_kicad(release, staging).await?;
                (
                    unpack::cli(&staging.join("kicad")),
                    unpack::cli(&version_dir.join("kicad")),
                )
            }
        };
        let version = cli_version(&cli).await?;
        // `kicad-cli version` omits the build, which the pin records.
        let kicad_version = if user_kicad.is_some() {
            &version
        } else {
            &release.kicad.version
        };
        tokio::fs::write(staging.join(KICAD_VERSION_FILE), kicad_version).await?;
        if let Some(libraries) = libraries_dir(&published_cli) {
            tokio::fs::write(
                staging.join(LIBRARIES_FILE),
                libraries.display().to_string(),
            )
            .await?;
        }
        self.create_venv(latest, staging).await?;
        let routing_tools = match routing_tools_asset(release) {
            Some(asset) => {
                self.download_routing_tools(asset, staging).await?;
                self.write_file(latest, KICAD_VIEW_FILE, staging).await?;
                Some(version_dir.join(ROUTING_TOOLS_DIR))
            }
            None => None,
        };
        self.write_file(latest, KIPY_API_FILE, staging).await?;
        // Only the AppImage bundles its own fontconfig.
        let fonts_conf = (cfg!(target_os = "linux") && user_kicad.is_none())
            .then(|| version_dir.join(FONTS_CONF_FILE));
        if fonts_conf.is_some() {
            let contents =
                tokio::task::spawn_blocking(|| host_fontconfig(Path::new(HOST_FONTCONFIG_DIR)))
                    .await?;
            tokio::fs::write(staging.join(FONTS_CONF_FILE), contents).await?;
        }
        let (major, minor) = major_minor(&version)
            .with_context(|| format!("Unrecognized KiCad version {version}"))?;
        let config_dir = staging.join(CONFIG_DIR).join(format!("{major}.{minor}"));
        tokio::fs::create_dir_all(&config_dir).await?;
        tokio::task::spawn_blocking(move || match template_dir(&cli) {
            Some(template) => copy_lib_tables(&template, &config_dir),
            None => {
                tracing::warn!("KiCad at {} has no library table templates", cli.display());
                Ok(())
            }
        })
        .await??;
        launchers::write(
            &staging.join(LAUNCHER_DIR),
            launchers::launchers(
                &published_cli,
                &venv_python(version_dir),
                &version_dir.join(KIPY_API_FILE),
                &version_dir.join(KICAD_VIEW_FILE),
                routing_tools.as_deref(),
                fonts_conf.as_deref(),
                &version_dir.join(CONFIG_DIR),
            ),
        )
        .await?;
        Ok(())
    }

    async fn write_file(&self, latest: &Latest, name: &str, dir: &Path) -> anyhow::Result<()> {
        let contents = self.fetch_file(&latest.commit, name).await?;
        tokio::fs::write(dir.join(name), contents).await?;
        Ok(())
    }

    async fn download_kicad(&self, release: &Release, staging: &Path) -> anyhow::Result<()> {
        let asset = release
            .platforms
            .get(release_platform()?)
            .context("KiCad has no build for this platform")?;
        ensure!(
            fs4::available_space(staging)? >= REQUIRED_FREE_BYTES,
            "KiCad needs about 10 GB of free disk space"
        );
        let download = staging.join(download_name(&asset.url));
        download_atomic(&self.client, &asset.url, &asset.checksum, &download).await?;
        let tree = staging.join("kicad");
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            fs::create_dir(&tree)?;
            unpack::unpack(&download, &tree).context("Couldn't unpack KiCad")?;
            fs::remove_file(&download)?;
            Ok(())
        })
        .await?
    }

    async fn download_routing_tools(&self, asset: &Asset, staging: &Path) -> anyhow::Result<()> {
        let download = staging.join(download_name(&asset.url));
        download_atomic(&self.client, &asset.url, &asset.checksum, &download).await?;
        let tree = staging.join(ROUTING_TOOLS_DIR);
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            tar::Archive::new(flate2::read::GzDecoder::new(File::open(&download)?))
                .unpack(&tree)
                .context("Couldn't unpack KiCadRoutingTools")?;
            fs::remove_file(&download)?;
            Ok(())
        })
        .await?
    }

    async fn create_venv(&self, latest: &Latest, staging: &Path) -> anyhow::Result<()> {
        let uv = self.python.uv();
        let venv = staging.join("venv");
        run_checked(
            "uv venv",
            Command::new(&uv)
                .args(["venv", "--no-config", "--relocatable", "--python"])
                .arg(self.python.python())
                .arg(&venv),
        )
        .await?;
        let python = venv_python(staging);
        self.write_file(latest, REQUIREMENTS_FILE, staging).await?;
        let requirements = staging.join(REQUIREMENTS_FILE);
        run_checked(
            "Installing kipy's dependencies",
            Command::new(&uv)
                .args([
                    "pip",
                    "install",
                    "--no-config",
                    "--require-hashes",
                    "--python",
                ])
                .arg(&python)
                .arg("-r")
                .arg(&requirements),
        )
        .await?;
        let kipy = &latest.release.kipy;
        let wheel = staging.join(download_name(&kipy.url));
        download_atomic(&self.client, &kipy.url, &kipy.checksum, &wheel).await?;
        run_checked(
            "Installing kipy",
            Command::new(&uv)
                .args(["pip", "install", "--no-config", "--no-deps", "--python"])
                .arg(&python)
                .arg(&wheel),
        )
        .await?;
        tokio::fs::remove_file(requirements).await?;
        tokio::fs::remove_file(wheel).await?;
        Ok(())
    }
}

fn routing_tools_asset(release: &Release) -> Option<&Asset> {
    release
        .routing_tools
        .platforms
        .get(release_platform().ok()?)
}

fn installed_version(root: &Path) -> Option<String> {
    installed_versions(root)
        .into_iter()
        .filter(|version| ready_version(&root.join(version)))
        .max_by_key(|version| {
            version
                .trim_start_matches('v')
                .split(['.', '-', '+'])
                .map(|part| part.parse::<u64>().unwrap_or(0))
                .collect::<Vec<_>>()
        })
}

fn ready_version(dir: &Path) -> bool {
    dir.join(KICAD_VERSION_FILE).is_file() && dir.join(LAUNCHER_DIR).join("kicad-cli").is_file()
}

fn installed_kicad_version(root: &Path, dir: &str) -> Option<String> {
    let version = fs::read_to_string(root.join(dir).join(KICAD_VERSION_FILE)).ok()?;
    Some(version.trim().to_owned())
}

fn installed_versions(root: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|file_type| file_type.is_dir()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_version(name))
        .collect()
}

fn sync_launchers(root: &Path, version: Option<&str>) -> io::Result<()> {
    let target = root.join(LAUNCHER_DIR);
    let Some(version) = version else {
        return match fs::remove_dir_all(&target) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    };
    fs::create_dir_all(&target)?;
    for entry in fs::read_dir(root.join(version).join(LAUNCHER_DIR))? {
        let entry = entry?;
        let temporary = target.join(format!(".{}.tmp", entry.file_name().to_string_lossy()));
        fs::copy(entry.path(), &temporary)?;
        fs::rename(&temporary, target.join(entry.file_name()))?;
    }
    Ok(())
}

fn repair_unless_installing(root: &Path) -> io::Result<()> {
    if !root.is_dir() {
        return Ok(());
    }
    let lock = open_lock_file(&root.join(INSTALL_LOCK))?;
    match lock.try_lock() {
        Ok(()) => {
            remove_leftovers(root)?;
            let installed = installed_version(root);
            sync_launchers(root, installed.as_deref())?;
            match installed {
                Some(dir) => refresh_fonts_conf(&root.join(dir)),
                None => Ok(()),
            }
        }
        Err(fs::TryLockError::WouldBlock) => Ok(()),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
}

fn refresh_fonts_conf(dir: &Path) -> io::Result<()> {
    let path = dir.join(FONTS_CONF_FILE);
    let contents = host_fontconfig(Path::new(HOST_FONTCONFIG_DIR));
    if fs::read_to_string(&path).is_ok_and(|current| current != contents) {
        let temporary = tempfile::NamedTempFile::new_in(dir)?;
        fs::write(temporary.path(), contents)?;
        temporary.persist(&path).map_err(|error| error.error)?;
    }
    Ok(())
}

/// The AppImage's fontconfig 2.14 reads the host's config and prints dozens of warnings on
/// every load for conf.d files using fontconfig 2.17's `genericfamily`, which it can't apply
/// anyway. Its config is the host's without those files.
fn host_fontconfig(host: &Path) -> String {
    let mut includes: Vec<PathBuf> = fs::read_dir(host.join("conf.d"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            // fontconfig loads only these names from a conf.d directory.
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            name.starts_with(|character: char| character.is_ascii_digit())
                && name.ends_with(".conf")
                && fs::read_to_string(path).is_ok_and(|config| !config.contains("genericfamily"))
        })
        .collect();
    includes.sort();
    let includes = includes
        .iter()
        .map(|path| {
            format!(
                "<include ignore_missing=\"yes\">{}</include>",
                path.display()
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    // Without a host config, fontconfig falls back to this directory.
    let fonts_conf = fs::read_to_string(host.join("fonts.conf"))
        .unwrap_or_else(|_| "<fontconfig><dir>/usr/share/fonts</dir></fontconfig>\n".to_owned());
    const CLOSE: &str = "</include>";
    fonts_conf
        .split_inclusive(CLOSE)
        .map(|piece| {
            let conf_d_include = piece
                .strip_suffix(CLOSE)
                .and_then(|element| element.rsplit_once("<include"))
                .filter(|(_, include)| {
                    include
                        .rsplit_once('>')
                        .is_some_and(|(_, target)| target.trim().ends_with("conf.d"))
                });
            match conf_d_include {
                Some((before, _)) => format!("{before}{includes}"),
                None => piece.to_owned(),
            }
        })
        .collect()
}

fn remove_leftovers(root: &Path) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if (name.starts_with(STAGING_PREFIX) || is_tombstone(&name)) && entry.file_type()?.is_dir()
        {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

fn download_name(url: &str) -> &str {
    url.rsplit('/').next().unwrap_or(url)
}

async fn find_user_kicad(root: &Path) -> Option<PathBuf> {
    let name = format!("kicad-cli{}", std::env::consts::EXE_SUFFIX);
    let on_path = std::env::var_os("PATH")
        .map(|path| {
            std::env::split_paths(&path)
                .map(|dir| dir.join(&name))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for cli in on_path.into_iter().chain(installed_kicad_clis()) {
        // Launchers find the KiCad install from the CLI's real location. Windows installs
        // aren't symlinked, and canonicalizing there would give `\\?\` paths.
        let cli = if cfg!(windows) {
            cli
        } else {
            fs::canonicalize(&cli).unwrap_or(cli)
        };
        if cli.is_file() && !cli.starts_with(root) && supports_kipy(&cli).await {
            return Some(cli);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn installed_kicad_clis() -> Vec<PathBuf> {
    newest_first(Path::new("/Applications"), "KiCad")
        .into_iter()
        .map(|dir| dir.join("KiCad.app/Contents/MacOS/kicad-cli"))
        .collect()
}

#[cfg(windows)]
fn installed_kicad_clis() -> Vec<PathBuf> {
    let program_files = std::env::var_os("ProgramFiles")
        .map_or_else(|| PathBuf::from(r"C:\Program Files"), PathBuf::from);
    newest_first(&program_files.join("KiCad"), "")
        .into_iter()
        .map(|dir| dir.join("bin").join("kicad-cli.exe"))
        .collect()
}

#[cfg(not(any(target_os = "macos", windows)))]
fn installed_kicad_clis() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(any(target_os = "macos", windows))]
fn newest_first(parent: &Path, prefix: &str) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = fs::read_dir(parent)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(prefix))
        .map(|entry| entry.path())
        .collect();
    dirs.sort_by(|a, b| b.cmp(a));
    dirs
}

async fn supports_kipy(cli: &Path) -> bool {
    let Ok(version) = cli_version(cli).await else {
        return false;
    };
    major_minor(&version).is_some_and(|version| version >= (10, 99))
        && run(
            Command::new(cli).args(["api-server", "--help"]),
            PROBE_TIMEOUT,
        )
        .await
        .is_ok_and(|output| output.status.success())
}

async fn cli_version(cli: &Path) -> anyhow::Result<String> {
    let output = run(Command::new(cli).arg("version"), PROBE_TIMEOUT).await?;
    ensure!(
        output.status.success(),
        "{} version exited with {}",
        cli.display(),
        output.status
    );
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn major_minor(version: &str) -> Option<(u32, u32)> {
    let start = version.find(|character: char| character.is_ascii_digit())?;
    let mut parts = version[start..].split(|character: char| !character.is_ascii_digit());
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

async fn run(command: &mut Command, timeout: Duration) -> anyhow::Result<Output> {
    let program = command.as_std().get_program().to_owned();
    let output = command.stdin(Stdio::null()).kill_on_drop(true).output();
    Ok(tokio::time::timeout(timeout, output)
        .await
        .with_context(|| format!("{} timed out", program.display()))??)
}

async fn run_checked(what: &str, command: &mut Command) -> anyhow::Result<()> {
    let output = run(command, COMMAND_TIMEOUT).await?;
    ensure!(
        output.status.success(),
        "{what} exited with {}: {}",
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

fn venv_python(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        dir.join("venv").join("Scripts").join("python.exe")
    } else {
        dir.join("venv/bin/python")
    }
}

fn libraries_dir(cli: &Path) -> Option<PathBuf> {
    let prefix = cli.parent()?.parent()?;
    Some(if cfg!(target_os = "macos") {
        prefix.join("SharedSupport")
    } else {
        prefix.join("share/kicad")
    })
}

fn template_dir(cli: &Path) -> Option<PathBuf> {
    let dir = libraries_dir(cli)?.join("template");
    dir.is_dir().then_some(dir)
}

fn copy_lib_tables(template: &Path, config: &Path) -> io::Result<()> {
    fs::create_dir_all(config)?;
    for name in LIB_TABLES {
        let (source, target) = (template.join(name), config.join(name));
        if source.is_file() {
            fs::copy(source, target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "installer/tests.rs"]
mod tests;
