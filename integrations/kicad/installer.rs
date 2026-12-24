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
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
use futures::FutureExt;
use futures::future::BoxFuture;
use serde::Deserialize;
use tokio::process::Command;

use crate::integration::Software;
use crate::kicad_cache::KiCadCache;
use crate::kicad_scenes::SchematicScene;
use crate::python_install::PythonTools;
use crate::tool_install::{
    Activity, Asset, INSTALL_LOCK, Lifecycle, SoftwareState, acquire_lock, download_atomic,
    is_tombstone, is_version, large_download_client, newest_version, open_lock_file,
    release_platform, remove_owned_contents,
};

const RELEASES_JSON: &str = include_str!("releases.json");
const REQUIREMENTS_TXT: &str = include_str!("requirements.txt");
const KIPY_API_PY: &str = include_str!("kipy-api.py");
const KICAD_VIEW_PY: &str = include_str!("kicad-view.py");
const REQUIREMENTS_FILE: &str = "requirements.txt";
const KIPY_API_FILE: &str = "kipy-api.py";
const KICAD_VIEW_FILE: &str = "kicad-view.py";
const FONTS_CONF_FILE: &str = "fonts.conf";
const HOST_FONTCONFIG_DIR: &str = "/etc/fonts";
const LIBRARIES_FILE: &str = "libraries-dir";
const ROUTING_TOOLS_DIR: &str = "routing-tools";
/// For agents only. KiCad doesn't read this name, so any KiCad keeps its own stock libraries.
const LIBRARIES_VARIABLE: &str = "SPROCKET_KICAD_LIBRARIES";
const ROUTING_TOOLS_VARIABLE: &str = "SPROCKET_KICAD_ROUTING_TOOLS";
const STAGING_PREFIX: &str = ".staging-";
const LAUNCHER_DIR: &str = "bin";
const CONFIG_DIR: &str = "config";
const CONFIG_VARIABLE: &str = "KICAD_CONFIG_HOME";
const KICAD_VERSION_FILE: &str = "kicad-version";
const REQUIRED_FREE_BYTES: u64 = 10 << 30;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const LIB_TABLES: [&str; 2] = ["fp-lib-table", "sym-lib-table"];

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

pub struct KiCadIntegration {
    root: PathBuf,
    python: Arc<PythonTools>,
    release: Release,
    client: reqwest::Client,
    lifecycle: Lifecycle,
    /// A board's export loads every component's STEP model, which takes seconds of CPU and
    /// hundreds of MB, so boards export one at a time.
    board_exports: tokio::sync::Semaphore,
    models: KiCadCache,
    netlists: tokio::sync::Semaphore,
    /// Each schematic's `SchematicNets` JSON, keyed by the scene version it names.
    nets: KiCadCache,
}

impl KiCadIntegration {
    pub(crate) fn new(data_dir: &Path, python: Arc<PythonTools>) -> anyhow::Result<Self> {
        Ok(Self {
            root: data_dir.join("connectors").join("kicad"),
            python,
            release: serde_json::from_str(RELEASES_JSON)?,
            client: large_download_client()?,
            lifecycle: Lifecycle::default(),
            board_exports: tokio::sync::Semaphore::new(1),
            models: KiCadCache::default(),
            netlists: tokio::sync::Semaphore::new(1),
            nets: KiCadCache::default(),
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

    pub fn software_state(&self) -> SoftwareState {
        match self.lifecycle.activity() {
            Activity::Installing => SoftwareState::Installing,
            Activity::Failed(error) => SoftwareState::Retry { error },
            Activity::Idle => match installed_version(&self.root) {
                None => SoftwareState::NotInstalled,
                Some(installed) if installed != self.pinned_version() => {
                    SoftwareState::UpdateAvailable
                }
                Some(_) => SoftwareState::Installed,
            },
        }
    }

    fn pinned_version(&self) -> String {
        format!("v{}", self.release.version)
    }

    pub async fn install_or_update(&self) -> anyhow::Result<()> {
        self.lifecycle
            .run(async {
                tokio::fs::create_dir_all(&self.root).await?;
                let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
                let installed = AssertUnwindSafe(self.install_pinned())
                    .catch_unwind()
                    .await
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("KiCad install panicked")));
                let Err(error) = installed else {
                    return Ok(());
                };
                match self.remove_owned_contents().await {
                    Ok(()) => Err(error),
                    Err(cleanup) => {
                        Err(error.context(format!("KiCad cleanup failed: {cleanup:#}")))
                    }
                }
            })
            .await
    }

    pub async fn uninstall(&self) -> anyhow::Result<()> {
        self.lifecycle
            .run(async {
                if !self.root.try_exists()? {
                    return Ok(());
                }
                let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
                self.remove_owned_contents().await
            })
            .await
    }

    async fn remove_owned_contents(&self) -> anyhow::Result<()> {
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || remove_owned_contents(&root))
            .await?
            .context("Couldn't remove KiCad integration files. Close KiCad and retry.")
    }

    pub fn installed_version(&self) -> Option<String> {
        if matches!(self.lifecycle.activity(), Activity::Idle) {
            installed_version(&self.root)
        } else {
            None
        }
    }

    pub fn kicad_version(&self) -> Option<String> {
        self.installed_version()
            .as_deref()
            .and_then(|dir| installed_kicad_version(&self.root, dir))
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.root.join(LAUNCHER_DIR)
    }

    fn cli(&self, purpose: &str) -> anyhow::Result<PathBuf> {
        let cli = self.bin_dir().join(format!(
            "kicad-cli{}",
            if cfg!(windows) { ".cmd" } else { "" }
        ));
        ensure!(
            cli.is_file(),
            "Install the KiCad integration in Settings to {purpose}."
        );
        Ok(cli)
    }

    /// Names the scene's nets from KiCad's netlist, which takes seconds on large schematics, as
    /// JSON with the scene version they name.
    pub async fn schematic_nets(
        &self,
        workspace: &Path,
        scene: Arc<SchematicScene>,
    ) -> anyhow::Result<Arc<[u8]>> {
        let key = workspace.join(&scene.root);
        if let Some(nets) = self.nets.get(&key, &scene.version) {
            return Ok(nets);
        }
        let _permit = self.netlists.acquire().await?;
        if let Some(nets) = self.nets.get(&key, &scene.version) {
            return Ok(nets);
        }
        let cli = self.cli("highlight nets")?;
        // kicad-cli saves the project's local settings next to the schematic it loads, so it
        // loads a copy and leaves the workspace untouched.
        let temporary = tempfile::tempdir()?;
        let project = Path::new(&scene.root).with_extension("kicad_pro");
        for path in scene.sheets().map(Path::new).chain([project.as_path()]) {
            let copy = temporary.path().join("project").join(path);
            if let Some(parent) = copy.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            match tokio::fs::copy(workspace.join(path), &copy).await {
                Ok(_) => {}
                Err(error) if path == project && error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(error).with_context(|| format!("copying {}", path.display()));
                }
            }
        }
        let output = temporary.path().join("netlist.net");
        run_checked(
            "KiCad's netlist export",
            Command::new(cli)
                .args([
                    "sch",
                    "export",
                    "netlist",
                    "--format",
                    "kicadsexpr",
                    "--output",
                ])
                .arg(&output)
                .arg(temporary.path().join("project").join(&scene.root)),
        )
        .await?;
        let netlist = tokio::fs::read_to_string(output).await?;
        let version = scene.version.clone();
        let nets: Arc<[u8]> = tokio::task::spawn_blocking(move || {
            let nets = scene.connectivity.nets(&netlist)?;
            anyhow::Ok(serde_json::to_vec(&serde_json::json!({
                "version": scene.version,
                "nets": nets.nets,
                "items": nets.items,
            }))?)
        })
        .await??
        .into();
        self.nets.insert(key, version, Arc::clone(&nets));
        Ok(nets)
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
        let cli = self.cli("show component models")?;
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

    /// Points any KiCad an agent starts, including the user's own, at Sprocket's KiCad config.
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

    async fn install_pinned(&self) -> anyhow::Result<()> {
        let pinned = self.pinned_version();
        let version_dir = self.root.join(&pinned);
        if !ready_version(&version_dir) || !version_dir.join(CONFIG_DIR).is_dir() {
            self.remove_owned_contents().await?;
            let staging = tempfile::Builder::new()
                .prefix(STAGING_PREFIX)
                .tempdir_in(&self.root)?;
            let published = match self.stage(staging.path(), &version_dir).await {
                Ok(()) => tokio::fs::rename(staging.path(), &version_dir)
                    .await
                    .map_err(anyhow::Error::from),
                Err(error) => Err(error),
            };
            tokio::task::spawn_blocking(move || drop(staging)).await?;
            published?;
        }
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || sync_launchers(&root, Some(&pinned))).await??;
        Ok(())
    }

    async fn stage(&self, staging: &Path, version_dir: &Path) -> anyhow::Result<()> {
        self.python
            .ensure_installed()
            .await
            .context("Python setup failed")?;
        let user_kicad = find_user_kicad(&self.root).await;
        let (cli, published_cli) = match &user_kicad {
            Some(cli) => (cli.clone(), cli.clone()),
            None => {
                self.download_kicad(staging).await?;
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
            &self.release.kicad.version
        };
        tokio::fs::write(staging.join(KICAD_VERSION_FILE), kicad_version).await?;
        if let Some(libraries) = libraries_dir(&published_cli) {
            tokio::fs::write(
                staging.join(LIBRARIES_FILE),
                libraries.display().to_string(),
            )
            .await?;
        }
        self.create_venv(staging).await?;
        let routing_tools = match routing_tools_asset(&self.release) {
            Some(asset) => {
                self.download_routing_tools(asset, staging).await?;
                tokio::fs::write(staging.join(KICAD_VIEW_FILE), KICAD_VIEW_PY).await?;
                Some(version_dir.join(ROUTING_TOOLS_DIR))
            }
            None => None,
        };
        tokio::fs::write(staging.join(KIPY_API_FILE), KIPY_API_PY).await?;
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

    async fn download_kicad(&self, staging: &Path) -> anyhow::Result<()> {
        let asset = self
            .release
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

    async fn create_venv(&self, staging: &Path) -> anyhow::Result<()> {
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
        let requirements = staging.join(REQUIREMENTS_FILE);
        tokio::fs::write(&requirements, REQUIREMENTS_TXT).await?;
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
        let kipy = &self.release.kipy;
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
    newest_version(
        installed_versions(root)
            .into_iter()
            .filter(|version| ready_version(&root.join(version))),
    )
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

impl Software for KiCadIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { KiCadIntegration::software_state(self) })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.installed_version().is_some() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.kicad_version() })
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(KiCadIntegration::install_or_update(self))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(KiCadIntegration::uninstall(self))
    }
}

#[cfg(test)]
#[path = "installer/tests.rs"]
mod tests;
