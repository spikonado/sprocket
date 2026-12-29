mod commands;

use std::io::{ErrorKind, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use anyhow::Context;
use clap::{Args, Parser, Subcommand};
use sprocket_server::{
    INSTALLED_WEB_DIR, PairingProofRequest, PairingProofResponse, RunOptions, ServerConfig,
    browser_launch_url, load_repo_env, pairing_proof_message, read_pairing_credential, run,
    verify_pairing_proof,
};
use sprocket_workspace::{SPROCKET_VERSION, resolve_workspace_root};
use tracing_subscriber::EnvFilter;
use uuid::Uuid;

const DESKTOP_EXECUTABLE_ENV: &str = "SPROCKET_DESKTOP_EXECUTABLE";
const DESKTOP_EXECUTABLE_FILE: &str = "desktop-executable";
const DESKTOP_WORKSPACE_ARG: &str = "--sprocket-workspace";
const RESTARTED_ENV: &str = "SPROCKET_RESTARTED";
const DEFAULT_LOG_FILTER: &str = "error,sprocket_agent=info,sprocket_transcript=warn";
#[derive(Debug, Parser)]
#[command(
    name = "sprocket",
    about = "The best and only AI agent for developing both hardware and software",
    version = SPROCKET_VERSION,
    arg_required_else_help = false
)]
struct Cli {
    /// Launch only the web app in the default browser
    #[arg(long)]
    web: bool,

    /// Open this directory as a workspace in a new thread
    #[arg(value_name = "DIRECTORY")]
    directory: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Run an agent locally and wait for its result
    Run(commands::RunArgs),

    /// Sign in using a browser on any device
    Login(commands::LoginArgs),

    /// Sign out of this local profile in the app and CLI
    Logout,
    /// Start only the local Sprocket server
    Serve(ServeArgs),

    /// Update a global npm, bun, pnpm, or yarn installation on its current channel
    #[command(visible_alias = "upgrade")]
    Update(UpdateArgs),

    /// Run circuit and board simulations. The PCB Simulation integration's `pcb-sim` runs this
    #[command(hide = true)]
    PcbSim {
        #[command(subcommand)]
        command: sprocket_simulation::Command,
    },
}

#[derive(Debug, Args)]
struct ServeArgs {
    #[arg(long, hide = true)]
    cli_temporary: bool,
    #[command(flatten)]
    server: ServerConfig,

    /// Only print machine-readable startup output
    #[arg(long, env = "SPROCKET_QUIET")]
    quiet: bool,
}

#[derive(Debug, Args)]
struct UpdateArgs {
    /// Report whether an update is available without installing it
    #[arg(long)]
    check: bool,
}

fn main() -> std::process::ExitCode {
    match entry() {
        Ok(code) => std::process::ExitCode::from(code),
        Err(error) => {
            let _ = writeln!(std::io::stderr().lock(), "{error:#}");
            std::process::ExitCode::FAILURE
        }
    }
}

fn entry() -> anyhow::Result<u8> {
    // SAFETY: this runs before the Tokio runtime is constructed.
    let restarted = unsafe {
        load_repo_env();
        take_env_flag(RESTARTED_ENV)
    };

    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new(DEFAULT_LOG_FILTER))
        .add_directive("sprocket_server=error".parse()?);
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(std::io::stderr().is_terminal())
        .with_env_filter(filter)
        // tracing-subscriber reports failed writes with eprintln!, which panics once stderr is a closed pipe.
        .log_internal_errors(false)
        .init();

    let cli = Cli::parse();
    let workspace_path = cli
        .directory
        .as_deref()
        .map(resolve_launch_workspace)
        .transpose()?;
    match cli.command {
        Some(Commands::Run(args)) => {
            anyhow::ensure!(
                !cli.web && workspace_path.is_none(),
                "run does not accept app launch arguments; use run --directory instead"
            );
            commands::run(args)
        }
        Some(Commands::Login(args)) => {
            anyhow::ensure!(
                !cli.web && workspace_path.is_none(),
                "login does not accept app launch arguments"
            );
            commands::login(args)
        }
        Some(Commands::Logout) => {
            anyhow::ensure!(
                !cli.web && workspace_path.is_none(),
                "logout does not accept app launch arguments"
            );
            commands::logout()
        }
        Some(Commands::Serve(serve)) => {
            if cli.web {
                anyhow::bail!("`--web` cannot be combined with `serve`; run `sprocket --web`");
            }
            if workspace_path.is_some() {
                anyhow::bail!("a workspace directory cannot be combined with `serve`");
            }
            serve_local(serve.server, serve.quiet, false, None, serve.cli_temporary)?;
            Ok(0)
        }
        Some(Commands::Update(_)) => {
            anyhow::bail!("`sprocket update` requires the usesprocket package launcher")
        }
        Some(Commands::PcbSim { command }) => {
            anyhow::ensure!(
                !cli.web && workspace_path.is_none(),
                "pcb-sim does not accept app launch arguments"
            );
            Ok(if sprocket_simulation::run(command)? {
                0
            } else {
                1
            })
        }
        None => {
            let server = ServerConfig::try_parse_from(["sprocket"])?;
            if !cli.web && !restarted {
                if launch_desktop(&server.resolve_data_dir(), workspace_path.as_deref())? {
                    return Ok(0);
                }

                let _ = writeln!(
                    std::io::stderr().lock(),
                    "The desktop app was not found, running Sprocket in the browser instead.\n\
                     If it's installed, open it once so `sprocket` can find it.\n\
                     Note: This has no impact on Sprocket's capabilities or performance."
                );
            }
            serve_local(server, false, !restarted, workspace_path, false)?;
            Ok(0)
        }
    }
}

unsafe fn take_env_flag(key: &str) -> bool {
    let present = std::env::var_os(key).is_some();
    unsafe { std::env::remove_var(key) };
    present
}

fn resolve_launch_workspace(path: &Path) -> anyhow::Result<String> {
    let path = path
        .to_str()
        .context("workspace paths must contain valid UTF-8")?;
    resolve_workspace_root(path)?
        .to_str()
        .map(str::to_string)
        .context("workspace paths must contain valid UTF-8")
}

fn serve_local(
    server: ServerConfig,
    quiet: bool,
    open_browser: bool,
    workspace_path: Option<String>,
    temporary: bool,
) -> anyhow::Result<()> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async move {
            if open_browser
                && open_running_web_app(&server, workspace_path.as_deref()).await?
            {
                return Ok(());
            }

            if !server.api_only && server.resolve_static_dir().is_none() {
                anyhow::bail!(
                    "Web app files not found. Build them with `bun run --cwd apps/web build`, \
                     or install them to `<prefix>/{INSTALLED_WEB_DIR}`, or pass `--api-only` with the Vite dev server."
                );
            }

            if let Err(error) = init_analytics().await {
                tracing::warn!("analytics disabled: {error:#}");
            }
            let result = run(
                server,
                RunOptions {
                    temporary,
                    quiet,
                    open_browser,
                    workspace_path,
                },
            )
            .await;
            posthog_rs::shutdown().await;
            result
        })
}

async fn init_analytics() -> anyhow::Result<()> {
    let Some(api_key) = std::env::var("PUBLIC_POSTHOG_KEY")
        .ok()
        .filter(|key| !key.trim().is_empty())
    else {
        return Ok(());
    };
    let error_tracking = posthog_rs::ErrorTrackingOptionsBuilder::default()
        .capture_panics(true)
        // PostHog can't symbolicate Windows PDBs, so the frames only show misleading export names.
        .capture_stacktrace(!cfg!(windows))
        .build()?;
    let options = posthog_rs::ClientOptionsBuilder::default()
        .api_key(api_key)
        .host(posthog_rs::EU_INGESTION_ENDPOINT)
        .is_server(false)
        // Bounds how long exit and restart wait on an unreachable PostHog.
        .request_timeout_seconds(5)
        .shutdown_timeout_ms(2_000)
        .error_tracking(error_tracking)
        .before_send(|mut event| {
            let _ = event.insert_prop("site", "sprocket_app");
            let _ = event.insert_prop("app_version", SPROCKET_VERSION);
            Some(event)
        })
        .build()?;
    posthog_rs::init_global(options).await?;
    Ok(())
}

async fn open_running_web_app(
    server: &ServerConfig,
    workspace_path: Option<&str>,
) -> anyhow::Result<bool> {
    let expected_base_url = server.listen_url();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(750))
        .retry(reqwest::retry::never())
        .build()?;
    let challenge = Uuid::new_v4().to_string();
    let response = match client
        .post(format!("{expected_base_url}/api/auth/pairing-proof"))
        .json(&PairingProofRequest {
            challenge: challenge.clone(),
        })
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response,
        Ok(_) => anyhow::bail!(
            "Port {} is already used by another service; set SPROCKET_PORT to a free port",
            server.port
        ),
        // No Sprocket server proved itself. Windows filter drivers can swallow
        // SYNs to dead loopback ports, so a timeout is not a fatal signal here;
        // the subsequent TCP bind is the authoritative check.
        Err(error) if error.is_connect() || error.is_timeout() => return Ok(false),
        Err(error) => return Err(error).context("failed to check for a running Sprocket server"),
    };
    let pairing_proof = response
        .json::<PairingProofResponse>()
        .await
        .with_context(|| {
        format!(
            "port {} is already used by a service that is not Sprocket; set SPROCKET_PORT to a free port",
            server.port
        )
    })?;
    if pairing_proof.http_base_url.trim_end_matches('/') != expected_base_url {
        anyhow::bail!(
            "Port {} is already used by a different Sprocket configuration; set SPROCKET_PORT to a free port",
            server.port
        );
    }

    let data_dir = server.resolve_data_dir();
    let Some(credential) = read_pairing_credential(server)? else {
        anyhow::bail!(
            "Sprocket is already running at {expected_base_url}, but its pairing credential was not found in {}. Set SPROCKET_DATA_DIR to the running server's data directory",
            data_dir.display()
        );
    };
    let message = pairing_proof_message(
        &challenge,
        &pairing_proof.http_base_url,
        pairing_proof.web_ui_enabled,
    );
    if !verify_pairing_proof(&credential, &message, &pairing_proof.proof) {
        anyhow::bail!(
            "Sprocket is already running at {expected_base_url}, but it uses a different data directory. Set SPROCKET_DATA_DIR to the running server's data directory"
        );
    }
    if !pairing_proof.web_ui_enabled {
        anyhow::bail!(
            "Sprocket is already running at {expected_base_url} in API-only mode; stop it or set SPROCKET_PORT to launch the web app on a different port"
        );
    }

    let target = browser_launch_url(&expected_base_url, workspace_path);
    let _ = writeln!(
        std::io::stderr().lock(),
        "Sprocket is already running. Opening it in your browser…"
    );
    open::that_detached(&target)
        .with_context(|| format!("failed to open the browser; open {target} manually"))?;
    Ok(true)
}

fn launch_desktop(data_dir: &Path, workspace_path: Option<&str>) -> anyhow::Result<bool> {
    if let Some(target) = std::env::var_os(DESKTOP_EXECUTABLE_ENV).filter(|value| !value.is_empty())
    {
        spawn_desktop(Command::new(&target), workspace_path).with_context(|| {
            format!(
                "failed to launch desktop app from {DESKTOP_EXECUTABLE_ENV}={}",
                Path::new(&target).display()
            )
        })?;
        return Ok(true);
    }

    if let Some(target) = recorded_desktop_executable(data_dir) {
        match spawn_desktop(Command::new(&target), workspace_path) {
            Ok(()) => return Ok(true),
            // The app was uninstalled or moved since it last ran.
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).with_context(|| {
                    format!("failed to launch desktop app from {}", target.display())
                });
            }
        }
    }

    if let Some(launcher) = find_dev_desktop_launcher() {
        let mut command = Command::new("node");
        command.arg(launcher);
        match spawn_desktop(command, workspace_path) {
            Ok(()) => return Ok(true),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).context("failed to launch the desktop app with Node.js");
            }
        }
    }

    Ok(false)
}

fn recorded_desktop_executable(data_dir: &Path) -> Option<PathBuf> {
    let recorded = std::fs::read_to_string(data_dir.join(DESKTOP_EXECUTABLE_FILE)).ok()?;
    let path = PathBuf::from(recorded.trim());
    path.is_absolute().then_some(path)
}

fn spawn_desktop(mut command: Command, workspace_path: Option<&str>) -> std::io::Result<()> {
    // Electron treats this development override as a request to run its binary as Node.js.
    command.env_remove("ELECTRON_RUN_AS_NODE");
    if let Some(workspace_path) = workspace_path {
        command.arg(format!("{DESKTOP_WORKSPACE_ARG}={workspace_path}"));
    }

    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

#[cfg(debug_assertions)]
fn find_dev_desktop_launcher() -> Option<PathBuf> {
    let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/launch.cjs");
    candidate.is_file().then_some(candidate)
}

#[cfg(not(debug_assertions))]
fn find_dev_desktop_launcher() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests;
