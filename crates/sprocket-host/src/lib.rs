pub mod agent_launch;
pub mod artifact_watch;
#[path = "../../../integrations/azure/installer.rs"]
pub mod azure_integration;
#[path = "../../../integrations/blender/installer.rs"]
pub mod blender_integration;
pub mod browser;
mod browser_install;
mod bun_install;
pub mod chatgpt_credentials;
mod checkout_pulls;
pub mod claude_code_cli;
pub mod cli_install;
pub mod cli_integration;
pub mod command_sessions;
pub mod convex_clients;
mod desktop_install;
pub mod device_sign_in;
mod gh_install;
mod git_install;
#[path = "../../../integrations/github/installer.rs"]
pub mod github_integration;
#[path = "../../../integrations/godot/installer.rs"]
pub mod godot_integration;
#[path = "../../../integrations/google-cloud/installer.rs"]
pub mod google_cloud_integration;
pub mod grok_credentials;
pub mod integration;
pub mod integration_preferences;
pub mod integration_setup;
mod kicad_cache;
#[path = "../../../integrations/kicad/installer.rs"]
pub mod kicad_integration;
pub mod kicad_scenes;
pub mod lifetime;
mod local_copies;
pub mod machine_identity;
pub mod machines;
mod mcp_client;
pub mod mcp_store;
pub mod muse_cli;
pub mod native_auth;
mod node_install;
pub mod npm_integration;
pub mod package_update;
#[path = "../../../integrations/pcb-simulation/installer.rs"]
pub mod pcb_simulation_integration;
pub mod profile;
pub mod project_attachments;
mod python_install;
pub mod run_recovery;
mod sealed_file;
pub mod service_hub;
#[path = "../../../integrations/solidcraft/installer.rs"]
pub mod solidcraft_integration;
mod subagent_launcher;
pub mod thread_titles;
mod tool_install;
pub mod transcript_client;
pub mod transcript_watch;
mod wakatime;
mod watch_registry;
mod work_sync;
pub mod workspace_search;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sprocket_transcript::{LiveCompletionHub, TranscriptStore};
use tokio::task::JoinHandle;

use crate::artifact_watch::ArtifactWatchers;
use crate::blender_integration::BlenderIntegration;
use crate::browser::BrowserManager;
use crate::chatgpt_credentials::ChatGptService;
use crate::claude_code_cli::ClaudeCodeCli;
use crate::cli_integration::CliIntegration;
use crate::command_sessions::ThreadCommandSessions;
use crate::convex_clients::ConvexClients;
use crate::github_integration::GitHubIntegration;
use crate::godot_integration::GodotIntegration;
use crate::grok_credentials::GrokService;
use crate::integration_setup::IntegrationSetups;
use crate::kicad_integration::KiCadIntegration;
use crate::kicad_scenes::KiCadScenes;
use crate::lifetime::HostLifetime;
use crate::machine_identity::MachineIdentity;
use crate::machines::MachineManager;
use crate::mcp_store::McpStore;
use crate::muse_cli::MuseCli;
use crate::native_auth::{BrowserSessions, NativeAuthManager};
use crate::npm_integration::NpmIntegration;
use crate::package_update::PackageUpdateManager;
use crate::pcb_simulation_integration::PcbSimulationIntegration;
use crate::project_attachments::{ProjectAttachmentRecord, ProjectAttachmentStore};
use crate::python_install::PythonTools;
use crate::run_recovery::RunRecovery;
use crate::solidcraft_integration::SolidCraftIntegration;
pub use crate::tool_install::ToolInstall;
use crate::tool_install::{PinnedTool, append_path, prepend_path};
use crate::transcript_client::UserConvexClient;
use crate::transcript_watch::TranscriptWatchers;
use crate::workspace_search::WorkspaceSearchIndex;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const TRANSCRIPT_CLEANUP_INTERVAL: Duration = Duration::from_secs(60 * 60);
/// Leaves startup work, such as run recovery, the first turn at Convex.
const TRANSCRIPT_CLEANUP_DELAY: Duration = Duration::from_secs(60);

pub fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) async fn run_to_completion<T: Send + 'static>(
    task: impl Future<Output = T> + Send + 'static,
) -> Result<T, tokio::task::JoinError> {
    tokio::spawn(task).await
}

pub struct HostConfig {
    pub data_dir: PathBuf,
    pub convex_deployment_url: String,
    pub model_gateway_url: String,
    pub native_login_callback_url: String,
    pub browser_sessions: Option<Arc<dyn BrowserSessions>>,
    pub temporary: bool,
}

#[derive(Clone)]
pub struct Host {
    pub lifetime: Arc<HostLifetime>,
    pub native_auth: Arc<NativeAuthManager>,
    pub chatgpt_credentials: Arc<ChatGptService>,
    pub grok_credentials: Arc<GrokService>,
    pub github: Arc<GitHubIntegration>,
    pub azure: Arc<azure_integration::AzureIntegration>,
    pub google_cloud: Arc<google_cloud_integration::GoogleCloudIntegration>,
    pub convex_integration: Arc<NpmIntegration>,
    pub cloudflare: Arc<NpmIntegration>,
    pub posthog: Arc<NpmIntegration>,
    pub integration_setups: Arc<IntegrationSetups>,
    pub(crate) local_mcp_processes: Arc<mcp_client::LocalMcpProcesses>,
    pub project_attachments: Arc<ProjectAttachmentStore>,
    pub transcript: Arc<TranscriptStore>,
    pub transcript_watchers: Arc<TranscriptWatchers>,
    pub artifact_watchers: Arc<ArtifactWatchers>,
    pub workspace_search: Arc<WorkspaceSearchIndex>,
    pub machines: Arc<MachineManager>,
    pub live_completions: Arc<LiveCompletionHub>,
    pub command_sessions: Arc<ThreadCommandSessions>,
    pub convex: Arc<ConvexClients>,
    pub gateway: Arc<sprocket_agent::ModelGateway>,
    pub machine_identity: Arc<MachineIdentity>,
    pub run_recovery: Arc<RunRecovery>,
    pub package_updates: Arc<PackageUpdateManager>,
    pub browsers: Arc<BrowserManager>,
    pub blender: Arc<BlenderIntegration>,
    pub godot: Arc<GodotIntegration>,
    pub kicad: Arc<KiCadIntegration>,
    pub pcb_simulation: Arc<PcbSimulationIntegration>,
    pub solidcraft: Arc<SolidCraftIntegration>,
    pub cli_integrations: BTreeMap<&'static str, Arc<CliIntegration>>,
    pub kicad_scenes: Arc<KiCadScenes>,
    pub mcp: Arc<McpStore>,
    pub claude_code_cli: Arc<ClaudeCodeCli>,
    pub claude_code: sprocket_agent::ClaudeCode,
    pub muse_cli: Arc<MuseCli>,
    pub muse: sprocket_agent::Muse,
    bun: Arc<PinnedTool>,
    desktop: Arc<PinnedTool>,
    gh: Arc<PinnedTool>,
    git: Option<Arc<PinnedTool>>,
    node: Arc<PinnedTool>,
    python: Arc<PythonTools>,
    repository_key_moves: Arc<tokio::sync::Mutex<()>>,
}

impl Host {
    pub fn load(config: HostConfig) -> anyhow::Result<Self> {
        let native_auth = NativeAuthManager::new(
            config.convex_deployment_url.clone(),
            config.native_login_callback_url,
            &config.data_dir,
            config.browser_sessions,
        );
        Self::assemble(
            native_auth,
            &config.data_dir,
            config.convex_deployment_url,
            config.model_gateway_url,
            ChatGptService::load_or_unavailable(&config.data_dir)?,
            GrokService::load_or_unavailable(&config.data_dir)?,
            PackageUpdateManager::from_env(config.temporary),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn assemble(
        native_auth: Arc<NativeAuthManager>,
        data_dir: &Path,
        convex_deployment_url: String,
        model_gateway_url: String,
        chatgpt_credentials: Arc<ChatGptService>,
        grok_credentials: Arc<GrokService>,
        package_updates: Arc<PackageUpdateManager>,
    ) -> anyhow::Result<Self> {
        let machine_identity = Arc::new(MachineIdentity::load(data_dir)?);
        let transcript = TranscriptStore::new(data_dir.join("transcripts"));
        let python = Arc::new(PythonTools::new(data_dir)?);
        let claude_code_cli = Arc::new(ClaudeCodeCli::new());
        let muse_cli = Arc::new(MuseCli::new());
        let gh = Arc::new(gh_install::installer(data_dir)?);
        sprocket_workspace::github::use_pinned_gh(gh_install::executable(&gh));
        let convex = ConvexClients::new(convex_deployment_url, Arc::clone(&native_auth));
        let node = Arc::new(node_install::installer(data_dir)?);
        Ok(Self {
            lifetime: HostLifetime::new(),
            chatgpt_credentials,
            grok_credentials,
            github: GitHubIntegration::load(data_dir, Arc::clone(&gh)),
            azure: Arc::new(azure_integration::AzureIntegration::new(
                data_dir,
                Arc::clone(&python),
            )?),
            google_cloud: Arc::new(google_cloud_integration::GoogleCloudIntegration::new(
                data_dir,
                Arc::clone(&python),
            )?),
            convex_integration: Arc::new(NpmIntegration::new(
                data_dir,
                Arc::clone(&node),
                &npm_integration::CONVEX,
            )?),
            cloudflare: Arc::new(NpmIntegration::new(
                data_dir,
                Arc::clone(&node),
                &npm_integration::CLOUDFLARE,
            )?),
            posthog: Arc::new(NpmIntegration::new(
                data_dir,
                Arc::clone(&node),
                &npm_integration::POSTHOG,
            )?),
            integration_setups: Arc::new(IntegrationSetups::new(data_dir)),
            local_mcp_processes: Arc::default(),
            project_attachments: ProjectAttachmentStore::new(data_dir.to_path_buf()),
            transcript_watchers: TranscriptWatchers::new(
                Arc::clone(&convex),
                Arc::clone(&transcript),
            ),
            artifact_watchers: ArtifactWatchers::new(
                Arc::clone(&convex),
                Arc::clone(&native_auth),
                data_dir.join("artifact-bindings"),
            ),
            transcript,
            workspace_search: Arc::new(WorkspaceSearchIndex::new()),
            machines: MachineManager::new(Arc::clone(&convex), Arc::clone(&machine_identity)),
            native_auth,
            live_completions: Arc::new(LiveCompletionHub::new()),
            command_sessions: Arc::new(ThreadCommandSessions::new()),
            convex,
            gateway: Arc::new(sprocket_agent::ModelGateway::new(model_gateway_url)),
            machine_identity,
            run_recovery: RunRecovery::load(data_dir)?,
            package_updates,
            browsers: BrowserManager::new(data_dir.to_path_buf())?,
            blender: Arc::new(BlenderIntegration::new(data_dir)?),
            godot: Arc::new(GodotIntegration::new(data_dir)?),
            kicad: Arc::new(KiCadIntegration::new(data_dir, Arc::clone(&python))?),
            pcb_simulation: Arc::new(PcbSimulationIntegration::new(data_dir)?),
            solidcraft: Arc::new(SolidCraftIntegration::new(data_dir)?),
            cli_integrations: cli_integration::load_all(data_dir)?,
            kicad_scenes: Arc::default(),
            mcp: Arc::new(McpStore::new(data_dir, sealed_file::os_key_store())),
            claude_code: sprocket_agent::ClaudeCode::new(
                Arc::clone(&claude_code_cli) as _,
                data_dir.join("claude-code"),
            ),
            claude_code_cli,
            muse: sprocket_agent::Muse::new(Arc::clone(&muse_cli) as _),
            muse_cli,
            bun: Arc::new(bun_install::installer(data_dir)?),
            desktop: Arc::new(desktop_install::installer(data_dir)?),
            gh,
            git: cfg!(windows)
                .then(|| git_install::installer(data_dir))
                .transpose()?
                .map(Arc::new),
            node,
            python,
            repository_key_moves: Arc::default(),
        })
    }

    pub fn prepare_tools(&self) {
        self.browsers.prepare_tools();
        self.bun.prepare();
        self.desktop.prepare();
        self.gh.prepare();
        if let Some(git) = &self.git {
            git.prepare();
        }
        self.node.prepare();
        self.python.prepare();
        self.kicad.prepare();
    }

    pub fn tool_environment(&self) -> Vec<(OsString, OsString)> {
        let mut environment = append_path(
            prepend_path(
                self.browsers.environment(),
                [
                    self.blender.bin_dir(),
                    self.godot.bin_dir(),
                    self.kicad.bin_dir(),
                    self.pcb_simulation.bin_dir(),
                    self.solidcraft.bin_dir(),
                    self.desktop.bin_dir(),
                    self.gh.bin_dir(),
                    self.azure.bin_dir(),
                    self.google_cloud.bin_dir(),
                    self.convex_integration.bin_dir(),
                    self.cloudflare.bin_dir(),
                    self.posthog.bin_dir(),
                ]
                .into_iter()
                .chain(self.cli_integrations.values().map(|cli| cli.bin_dir())),
            ),
            [self.bun.bin_dir(), node_install::path_dir(&self.node)]
                .into_iter()
                .chain(self.python.bin_dirs())
                .chain(self.git.as_deref().map(git_install::path_dir)),
        );
        environment.extend(python_install::certificate_environment());
        environment.extend(self.blender.environment());
        environment.extend(self.google_cloud.environment());
        // Sprocket pins and updates the Slack CLI and hog.
        environment.push(("SLACK_SKIP_UPDATE".into(), "1".into()));
        environment.push(("HOG_NO_UPDATE_CHECK".into(), "1".into()));
        environment
    }

    pub fn available_clis(&self, ready_integrations: &[String]) -> Vec<String> {
        let [uv, python] = self.python.bin_dirs();
        let mut groups = vec![
            (self.bun.bin_dir(), vec!["bun", "bunx"]),
            (
                node_install::path_dir(&self.node),
                vec!["node", "npm", "npx"],
            ),
            (uv, vec!["uv", "uvx", "uvw"]),
            (python, vec!["python", "python3"]),
            (self.browsers.bin_dir(), vec!["agent-browser"]),
            (self.desktop.bin_dir(), vec!["agent-desktop"]),
            (self.gh.bin_dir(), vec!["gh"]),
        ];
        if let Some(git) = &self.git {
            groups.push((git_install::path_dir(git), vec!["git"]));
        }
        let mut clis: Vec<String> = groups
            .into_iter()
            .flat_map(|(directory, names)| {
                names.into_iter().filter_map(move |name| {
                    let suffixes: &[&str] = if cfg!(windows) {
                        &[".exe", ".cmd", ".bat"]
                    } else {
                        &[""]
                    };
                    suffixes
                        .iter()
                        .any(|suffix| directory.join(format!("{name}{suffix}")).is_file())
                        .then(|| name.to_string())
                })
            })
            .collect();
        let environment = self.tool_environment();
        for command in integration::bundles()
            .iter()
            .filter(|bundle| ready_integrations.contains(&bundle.integration_id))
            .flat_map(|bundle| bundle.cli_commands())
            .filter(|command| mcp_client::resolve_command(command, &environment).is_ok())
        {
            if !clis.iter().any(|cli| cli == command) {
                clis.push(command.into());
            }
        }
        clis
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test(
        native_auth: Arc<NativeAuthManager>,
        data_dir: &Path,
        package_updates: Arc<PackageUpdateManager>,
    ) -> Self {
        Self::assemble(
            native_auth,
            data_dir,
            "https://example.convex.cloud".to_string(),
            "http://127.0.0.1:9".to_string(),
            ChatGptService::load_or_unavailable(data_dir).expect("ChatGPT credential service"),
            GrokService::load_or_unavailable(data_dir).expect("Grok credential service"),
            package_updates,
        )
        .expect("test host")
    }

    pub async fn convex_client_for(&self, user_id: &str) -> anyhow::Result<UserConvexClient> {
        self.convex.client_for(user_id).await
    }

    pub fn spawn_repository_key_moves(&self, projects: &[ProjectAttachmentRecord]) {
        let moves: Vec<_> = projects
            .iter()
            .filter(|project| project.previous_repository_key.is_some())
            .cloned()
            .collect();
        if moves.is_empty() {
            return;
        }
        let Ok(guard) = Arc::clone(&self.repository_key_moves).try_lock_owned() else {
            return;
        };
        let host = self.clone();
        tokio::spawn(async move {
            let _guard = guard;
            if let Err(error) = host.move_pending_repository_keys(moves).await {
                tracing::warn!("moving threads to a new repository key failed: {error:#}");
            }
        });
    }

    async fn move_pending_repository_keys(
        &self,
        moves: Vec<ProjectAttachmentRecord>,
    ) -> anyhow::Result<()> {
        let Some(session) = self.native_auth.browser_session(false).await? else {
            return Ok(());
        };
        let client = self.convex_client_for(&session.user.id).await?;
        for project in moves {
            self.move_repository_key(&client, &project).await?;
        }
        Ok(())
    }

    pub async fn move_repository_key(
        &self,
        client: &UserConvexClient,
        project: &ProjectAttachmentRecord,
    ) -> anyhow::Result<()> {
        let Some(from) = &project.previous_repository_key else {
            return Ok(());
        };
        client
            .mutate::<serde_json::Value>(
                "repositoryKeys:move",
                std::collections::BTreeMap::from([
                    ("from".into(), from.clone().into()),
                    ("to".into(), project.repository_key.clone().into()),
                ]),
            )
            .await?;
        self.project_attachments
            .finish_repository_key_move(&project.workspace_path, from)
            .await
    }

    /// Ends machine presence first because ending it needs the native token.
    /// The wait is bounded so a pending registration can't outlast the CLI's
    /// logout timeout; presence then expires on its own.
    pub async fn sign_out(&self) -> anyhow::Result<()> {
        let _ = tokio::time::timeout(Duration::from_secs(10), self.machines.end_all()).await;
        self.native_auth.sign_out().await
    }

    pub fn start(&self) -> HostTasks {
        self.prepare_tools();
        self.recover_integration_setups();
        let host = self.clone();
        let transcript_cleanup = tokio::spawn(async move {
            let mut interval = tokio::time::interval_at(
                tokio::time::Instant::now() + TRANSCRIPT_CLEANUP_DELAY,
                TRANSCRIPT_CLEANUP_INTERVAL,
            );
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let now = std::time::SystemTime::now();
                if let Err(error) = host.transcript.prune_pending_attachments(now - DAY).await {
                    tracing::error!("failed to expire pending attachments: {error}");
                }
                if let Err(error) = local_copies::reconcile(&host).await {
                    tracing::warn!("couldn't sync local thread copies: {error:#}");
                }
            }
        });
        let command_sessions = Arc::clone(&self.command_sessions);
        let command_cleanup = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(60));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                command_sessions.prune().await;
            }
        });
        let gateway = Arc::clone(&self.gateway);
        HostTasks {
            catalog_refresh: tokio::spawn(async move { gateway.keep_catalog_fresh().await }),
            artifact_sync: self.artifact_watchers.start(),
            recovery: run_recovery::spawn(self.clone()),
            checkout_pulls: checkout_pulls::spawn(self.clone()),
            host: self.clone(),
            transcript_cleanup,
            command_cleanup,
        }
    }
}

pub struct HostTasks {
    artifact_sync: JoinHandle<()>,
    host: Host,
    transcript_cleanup: JoinHandle<()>,
    command_cleanup: JoinHandle<()>,
    catalog_refresh: JoinHandle<()>,
    recovery: JoinHandle<()>,
    checkout_pulls: JoinHandle<()>,
}

impl HostTasks {
    pub async fn shutdown(self) {
        let host = self.host;
        for task in [
            self.artifact_sync,
            self.transcript_cleanup,
            self.recovery,
            self.command_cleanup,
            self.checkout_pulls,
            self.catalog_refresh,
        ] {
            task.abort();
            let _ = task.await;
        }
        host.command_sessions.stop_all().await;
        host.browsers.shutdown().await;
        host.machines.shutdown().await;
    }
}
