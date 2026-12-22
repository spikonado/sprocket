use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use anyhow::Context;
use futures::future::join_all;
use sprocket_workspace::github::hide_console_window;
use tokio::process::Command;

use crate::Host;
use crate::device_sign_in::{CANCELED, DeviceSignIns, SignInStatus};
use crate::integration::{Bundle, BundleStatus, Login, SetupState, Software, bundle, bundles};
use crate::lifetime::HostLifetime;
use crate::tool_install::SoftwareState;

const ACCOUNT_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a passed account check is trusted, so a CLI that signs out elsewhere stops being
/// offered to agents.
const SIGNED_IN_TTL: Duration = Duration::from_secs(5 * 60);

/// Install takes an integration from nothing to signed in. A sign-in that fails, is canceled,
/// or is cut short by a restart uninstalls the integration again.
pub struct IntegrationSetups {
    setups: Mutex<HashMap<String, Setup>>,
    /// When each integration's account check last passed.
    signed_in: Mutex<HashMap<String, Instant>>,
    sign_ins: Arc<DeviceSignIns>,
    /// Holds one empty file per integration that is signing in, so a restart can undo it.
    markers: PathBuf,
}

/// An Install in progress, or the error that ended the last one.
#[derive(Clone)]
enum Setup {
    /// Installing the software, or undoing a sign-in that a restart interrupted.
    Installing,
    /// Running the CLI login, whose prompt `sign_ins` holds.
    SigningIn,
    /// `updating` marks a failed update, which the update bar retries.
    Failed { error: String, updating: bool },
}

impl IntegrationSetups {
    pub(crate) fn new(data_dir: &Path) -> Self {
        Self {
            setups: Mutex::default(),
            signed_in: Mutex::default(),
            sign_ins: Arc::default(),
            markers: data_dir.join("integration-sign-ins"),
        }
    }

    fn setups(&self) -> MutexGuard<'_, HashMap<String, Setup>> {
        self.setups.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, id: &str, setup: Option<Setup>) {
        let mut setups = self.setups();
        match setup {
            Some(setup) => setups.insert(id.to_string(), setup),
            None => setups.remove(id),
        };
    }

    /// Claims the integration for a new setup, unless one is already running or Sprocket is
    /// stopping, which would interrupt it.
    fn claim(&self, id: &str, lifetime: &HostLifetime) -> bool {
        let mut setups = self.setups();
        let running = matches!(setups.get(id), Some(Setup::Installing | Setup::SigningIn))
            // The login's session outlives the callback that ends its setup by a moment.
            || self.sign_ins.status(id).is_running();
        let claimed = !running && !lifetime.is_stopping();
        if claimed {
            setups.insert(id.to_string(), Setup::Installing);
        }
        claimed
    }

    fn signed_in_cache(&self) -> MutexGuard<'_, HashMap<String, Instant>> {
        self.signed_in
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn remember_signed_in(&self, id: &str) {
        self.signed_in_cache()
            .insert(id.to_string(), Instant::now());
    }

    fn recently_signed_in(&self, id: &str) -> bool {
        self.signed_in_cache()
            .get(id)
            .is_some_and(|checked| checked.elapsed() < SIGNED_IN_TTL)
    }

    fn marker(&self, id: &str) -> PathBuf {
        self.markers.join(id)
    }
}

impl Host {
    pub async fn integration_bundle_statuses(&self) -> Vec<BundleStatus> {
        join_all(bundles().iter().filter_map(|bundle| {
            let software = self.software(bundle)?;
            Some(self.bundle_status(bundle, software))
        }))
        .await
    }

    pub async fn integration_bundle_status(&self, id: &str) -> anyhow::Result<BundleStatus> {
        let (bundle, software) = software_bundle(self, id)?;
        Ok(self.bundle_status(bundle, software).await)
    }

    /// Installs the software, then signs in to its CLI if it isn't already, in the background.
    pub async fn start_integration_setup(&self, id: &str) -> anyhow::Result<BundleStatus> {
        self.start_setup(id, false).await
    }

    /// Updates the software in the background. It never signs in, so a lapsed login can't
    /// make an update uninstall the integration.
    pub async fn start_integration_update(&self, id: &str) -> anyhow::Result<BundleStatus> {
        self.start_setup(id, true).await
    }

    async fn start_setup(&self, id: &str, updating: bool) -> anyhow::Result<BundleStatus> {
        let (bundle, software) = software_bundle(self, id)?;
        if self.integration_setups.claim(id, &self.lifetime) {
            let host = self.clone();
            tokio::spawn(async move {
                if let Err(error) = host.set_up(bundle, updating).await {
                    tracing::warn!("Integration {} setup failed: {error:#}", bundle.id);
                    let error = format!("{error:#}");
                    host.integration_setups
                        .set(&bundle.id, Some(Setup::Failed { error, updating }));
                }
            });
        }
        Ok(self.bundle_status(bundle, software).await)
    }

    /// Restarts Sprocket unless an integration is being set up, since startup uninstalls one
    /// whose sign-in a restart interrupts. Setups can't start once the restart is requested.
    pub fn request_restart(&self) -> anyhow::Result<()> {
        let setups = self.integration_setups.setups();
        if let Some(id) = setups.iter().find_map(|(id, setup)| {
            matches!(setup, Setup::Installing | Setup::SigningIn).then_some(id)
        }) {
            let name = bundle(id).map_or(id.as_str(), |bundle| bundle.name.as_str());
            anyhow::bail!("Finish or cancel setting up {name} before restarting Sprocket.");
        }
        self.lifetime.request_restart()
    }

    pub async fn uninstall_integration(&self, id: &str) -> anyhow::Result<()> {
        self.remove_software(id).await?;
        // A marker left by a failed rollback would make the next start uninstall it again.
        self.remove_marker(id)
            .await
            .context("Couldn't clear its unfinished sign-in")?;
        let mut setups = self.integration_setups.setups();
        if matches!(setups.get(id), Some(Setup::Failed { .. })) {
            setups.remove(id);
        }
        Ok(())
    }

    pub fn cancel_integration_sign_in(&self, id: &str) {
        self.integration_setups.sign_ins.cancel(id);
    }

    pub fn submit_integration_code(&self, id: &str, code: &str) -> anyhow::Result<()> {
        self.integration_setups.sign_ins.submit_code(id, code)
    }

    /// Uninstalls an installed integration whose CLI has signed out, such as after its token
    /// expired, so setting it up again starts a fresh sign-in instead of showing it installed.
    pub(crate) async fn uninstall_if_signed_out(&self, id: &str) -> anyhow::Result<()> {
        let Ok((bundle, software)) = software_bundle(self, id) else {
            return Ok(());
        };
        if bundle.login.is_none() || !software.software_state().await.is_available() {
            return Ok(());
        }
        // The cache can predate the sign-out.
        self.integration_setups.signed_in_cache().remove(id);
        if self.integration_ready(bundle).await
            || !self.integration_setups.claim(id, &self.lifetime)
        {
            return Ok(());
        }
        let uninstalled = self.uninstall_integration(id).await;
        let failed = uninstalled.as_ref().err().map(|error| Setup::Failed {
            error: format!("{error:#}"),
            updating: false,
        });
        self.integration_setups.set(id, failed);
        uninstalled
    }

    /// Whether agents can use the integration: its software is ready and its CLI is signed in.
    pub(crate) async fn integration_ready(&self, bundle: &Bundle) -> bool {
        let Some(software) = self.software(bundle) else {
            return false;
        };
        software.ready().await
            && match &bundle.login {
                // GitHub's readiness already requires a signed-in host, Enterprise ones included,
                // while its login check covers only github.com.
                Some(_) if bundle.id == "github" => true,
                Some(login) => self.signed_in(bundle, login).await,
                None => true,
            }
    }

    /// Uninstalls integrations whose sign-in a restart interrupted.
    pub(crate) fn recover_integration_setups(&self) {
        let Ok(entries) = std::fs::read_dir(&self.integration_setups.markers) else {
            return;
        };
        let ids: Vec<String> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect();
        // Installs of these wait until recovery is done, so it can't remove a new install.
        for id in &ids {
            self.integration_setups.set(id, Some(Setup::Installing));
        }
        let host = self.clone();
        tokio::spawn(async move {
            for id in ids {
                let failed = if bundle(&id).is_none() {
                    let _ = host.remove_marker(&id).await;
                    None
                } else {
                    host.roll_back(&id).await.err().map(|error| {
                        tracing::warn!("Integration {id} recovery failed: {error:#}");
                        Setup::Failed {
                            error: format!("{error:#}"),
                            updating: false,
                        }
                    })
                };
                host.integration_setups.set(&id, failed);
            }
        });
    }

    async fn set_up(&self, bundle: &'static Bundle, updating: bool) -> anyhow::Result<()> {
        let id = &bundle.id;
        let setups = &self.integration_setups;
        let (_, software) = software_bundle(self, id)?;
        let login = match &bundle.login {
            Some(login) if !updating => login,
            // An unfinished sign-in's rollback that failed earlier still owes its uninstall, so
            // the update retries it instead of installing software that startup would remove.
            Some(_) if tokio::fs::try_exists(setups.marker(id)).await? => {
                self.roll_back(id).await?;
                setups.set(id, None);
                return Ok(());
            }
            _ => {
                let _processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
                software.install_or_update().await?;
                setups.set(id, None);
                return Ok(());
            }
        };
        // Written before installing, so a restart before sign-in finishes uninstalls it.
        let marker = setups.marker(id);
        tokio::fs::create_dir_all(&setups.markers).await?;
        tokio::fs::write(&marker, []).await?;
        let installed = {
            let _processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
            software.install_or_update().await
        };
        if let Err(error) = installed {
            // The installer reports its own failure and cleans up a partial install.
            let _ = tokio::fs::remove_file(&marker).await;
            return Err(error);
        }
        // Skips the cache, which can predate a sign-out outside Sprocket.
        if !login.check_is_local && self.check_signed_in(bundle, login).await {
            return self.finish_sign_in(id).await;
        }
        // Set before the login starts, so its callback always comes after.
        setups.set(id, Some(Setup::SigningIn));
        let host = self.clone();
        let command_host = self.clone();
        setups.sign_ins.start(
            id,
            login.steps.clone(),
            move |args| cli_command(&command_host, bundle, args),
            login.prompt,
            login.finishing_output.as_deref(),
            move |result| async move {
                let setups = &host.integration_setups;
                let id = &bundle.id;
                match result {
                    Ok(()) => {
                        // A CLI can exit successfully without signing in, such as wacli after
                        // WhatsApp rejects its session.
                        let finished = if host.check_signed_in(bundle, login).await {
                            if id == "github" {
                                sprocket_workspace::github::forget_cached_credentials();
                            }
                            host.finish_sign_in(id).await
                        } else {
                            let error = anyhow::anyhow!(
                                "Signing in to {} didn't finish. Try again.",
                                bundle.name
                            );
                            Err(host.roll_back_after(id, error).await)
                        };
                        if let Err(error) = finished {
                            let error = format!("{error:#}");
                            setups.set(
                                id,
                                Some(Setup::Failed {
                                    error,
                                    updating: false,
                                }),
                            );
                        }
                    }
                    Err(error) => {
                        // A failed cleanup is reported even for a canceled sign-in.
                        let error = match host.roll_back(id).await {
                            Ok(()) => (error != CANCELED).then_some(error),
                            Err(cleanup) => Some(both_errors(&error, &cleanup)),
                        };
                        setups.set(
                            id,
                            error.map(|error| Setup::Failed {
                                error,
                                updating: false,
                            }),
                        );
                    }
                }
            },
        );
        Ok(())
    }

    /// Completes a setup whose CLI is signed in. A marker left behind would make the next start
    /// uninstall it, so failing to remove one undoes the setup now instead.
    async fn finish_sign_in(&self, id: &str) -> anyhow::Result<()> {
        if let Err(error) = self.remove_marker(id).await {
            let error = anyhow::Error::new(error).context("Couldn't record the finished sign-in");
            return Err(self.roll_back_after(id, error).await);
        }
        self.integration_setups.set(id, None);
        Ok(())
    }

    /// Uninstalls an integration whose sign-in didn't finish. Its marker stays when that fails,
    /// so the next start tries again.
    async fn roll_back(&self, id: &str) -> anyhow::Result<()> {
        self.remove_software(id)
            .await
            .context("Couldn't remove it after its sign-in didn't finish")?;
        self.remove_marker(id)
            .await
            .context("Couldn't record its removal after its sign-in didn't finish")
    }

    /// Rolls back after `error`, which stays in the result when the rollback fails too.
    async fn roll_back_after(&self, id: &str, error: anyhow::Error) -> anyhow::Error {
        match self.roll_back(id).await {
            Ok(()) => error,
            Err(cleanup) => anyhow::anyhow!(both_errors(&format!("{error:#}"), &cleanup)),
        }
    }

    async fn remove_marker(&self, id: &str) -> std::io::Result<()> {
        match tokio::fs::remove_file(self.integration_setups.marker(id)).await {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }

    async fn remove_software(&self, id: &str) -> anyhow::Result<()> {
        let (bundle, software) = software_bundle(self, id)?;
        let mut processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
        processes.stop().await?;
        if let Some(logout) = bundle
            .login
            .as_ref()
            .and_then(|login| login.logout.as_ref())
        {
            self.sign_out_of_cli(bundle, logout).await;
        }
        software.uninstall().await?;
        self.integration_setups.signed_in_cache().remove(id);
        Ok(())
    }

    /// Signs out before the CLI is removed. A failure doesn't block removal, since the account
    /// can still be unlinked from the provider's side.
    async fn sign_out_of_cli(&self, bundle: &Bundle, args: &[String]) {
        let signed_out = async {
            let mut command = cli_command(self, bundle, args)?;
            command.stdin(Stdio::null()).kill_on_drop(true);
            let output = tokio::time::timeout(ACCOUNT_COMMAND_TIMEOUT, command.output())
                .await
                .context("Signing out timed out")??;
            anyhow::ensure!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
            anyhow::Ok(())
        };
        if let Err(error) = signed_out.await {
            tracing::warn!("Couldn't sign out of {}: {error:#}", bundle.name);
        }
    }

    async fn signed_in(&self, bundle: &Bundle, login: &Login) -> bool {
        self.integration_setups.recently_signed_in(&bundle.id)
            || self.check_signed_in(bundle, login).await
    }

    async fn check_signed_in(&self, bundle: &Bundle, login: &Login) -> bool {
        let Ok(mut command) = cli_command(self, bundle, &login.check) else {
            return false;
        };
        command
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let expected = login.signed_in_output.clone();
        let setups = self.integration_setups.clone();
        let id = bundle.id.clone();
        // Runs on its own task, so a caller with a shorter deadline still caches the result.
        tokio::spawn(async move {
            let signed_in = tokio::time::timeout(ACCOUNT_COMMAND_TIMEOUT, command.output())
                .await
                .is_ok_and(|output| {
                    output.is_ok_and(|output| {
                        output.status.success()
                            && expected.is_none_or(|expected| {
                                String::from_utf8_lossy(&output.stdout).contains(&expected)
                            })
                    })
                });
            if signed_in {
                setups.remember_signed_in(&id);
            }
            signed_in
        })
        .await
        .unwrap_or(false)
    }

    async fn bundle_status(
        &self,
        bundle: &'static Bundle,
        software: &dyn Software,
    ) -> BundleStatus {
        let installed = software.software_state().await;
        let setup = self.integration_setups.setups().get(&bundle.id).cloned();
        let update_available = matches!(installed, SoftwareState::UpdateAvailable)
            || matches!(setup, Some(Setup::Failed { updating: true, .. }));
        let state = match (setup, installed) {
            (Some(Setup::SigningIn), _) => {
                let prompt = match self.integration_setups.sign_ins.status(&bundle.id) {
                    SignInStatus::Waiting { prompt } => Some(prompt),
                    _ => None,
                };
                SetupState::SigningIn { prompt }
            }
            (Some(Setup::Installing), _) | (_, SoftwareState::Installing) => SetupState::Installing,
            (Some(Setup::Failed { error, .. }), _) | (_, SoftwareState::Retry { error }) => {
                SetupState::Failed { error }
            }
            (_, SoftwareState::NotInstalled) => SetupState::NotInstalled,
            (_, SoftwareState::Installed | SoftwareState::UpdateAvailable) => SetupState::Installed,
        };
        BundleStatus {
            id: &bundle.id,
            name: &bundle.name,
            description: &bundle.description,
            state,
            update_available,
            version: software.version().await,
        }
    }
}

fn software_bundle<'host>(
    host: &'host Host,
    id: &str,
) -> anyhow::Result<(&'static Bundle, &'host dyn Software)> {
    bundle(id)
        .and_then(|bundle| Some((bundle, host.software(bundle)?)))
        .with_context(|| format!("Integration '{id}' has nothing to install."))
}

fn both_errors(error: &str, cleanup: &anyhow::Error) -> String {
    format!("{}. {cleanup:#}", error.trim_end_matches('.'))
}

fn cli_command(host: &Host, bundle: &Bundle, args: &[String]) -> anyhow::Result<Command> {
    let cli = bundle
        .cli_commands()
        .next()
        .with_context(|| format!("{} has no CLI to sign in with.", bundle.name))?;
    let environment = host.tool_environment();
    let mut command = Command::new(crate::mcp_client::resolve_command(cli, &environment)?);
    command.args(args).envs(environment);
    hide_console_window(&mut command);
    Ok(command)
}

#[cfg(test)]
mod tests;
