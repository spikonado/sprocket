use std::collections::{HashMap, HashSet};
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
use crate::tool_install::SoftwareState;

const ACCOUNT_CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a passed account check is trusted, so a CLI that signs out elsewhere stops being
/// offered to agents.
const SIGNED_IN_TTL: Duration = Duration::from_secs(5 * 60);

/// Install takes an integration from nothing to signed in. A sign-in that fails, is canceled,
/// or is cut short by a restart uninstalls the integration again.
pub struct IntegrationSetups {
    sign_ins: Arc<DeviceSignIns>,
    state: Mutex<SetupProgress>,
    /// Holds one empty file per integration that is signing in, so a restart can undo it.
    markers: PathBuf,
}

#[derive(Default)]
struct SetupProgress {
    /// Setups between the Install click and the start of their sign-in.
    installing: HashSet<String>,
    /// When each integration's account check last passed.
    signed_in: HashMap<String, Instant>,
    errors: HashMap<String, String>,
}

impl IntegrationSetups {
    pub(crate) fn new(data_dir: &Path) -> Self {
        Self {
            sign_ins: Arc::default(),
            state: Mutex::default(),
            markers: data_dir.join("integration-sign-ins"),
        }
    }

    fn lock(&self) -> MutexGuard<'_, SetupProgress> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn marker(&self, id: &str) -> PathBuf {
        self.markers.join(id)
    }

    pub(crate) fn remember_signed_in(&self, id: &str) {
        self.lock().signed_in.insert(id.to_string(), Instant::now());
    }

    fn recently_signed_in(&self, id: &str) -> bool {
        self.lock()
            .signed_in
            .get(id)
            .is_some_and(|checked| checked.elapsed() < SIGNED_IN_TTL)
    }

    fn fail(&self, id: &str, error: String) {
        self.lock().errors.insert(id.to_string(), error);
    }
}

impl Host {
    pub async fn integration_bundle_statuses(&self) -> Vec<BundleStatus> {
        join_all(bundles().iter().filter_map(|bundle| {
            let software = self.software(bundle.installer.as_deref()?)?;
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
        let (bundle, software) = software_bundle(self, id)?;
        let started = {
            let mut progress = self.integration_setups.lock();
            let busy = progress.installing.contains(id)
                || self.integration_setups.sign_ins.status(id).is_running();
            if !busy {
                progress.installing.insert(id.to_string());
                progress.errors.remove(id);
            }
            !busy
        };
        if started {
            let host = self.clone();
            tokio::spawn(async move {
                if let Err(error) = host.set_up(bundle).await {
                    tracing::warn!("Integration {} setup failed: {error:#}", bundle.id);
                    host.integration_setups
                        .fail(&bundle.id, format!("{error:#}"));
                }
                host.integration_setups.lock().installing.remove(&bundle.id);
            });
        }
        Ok(self.bundle_status(bundle, software).await)
    }

    pub async fn uninstall_integration(&self, id: &str) -> anyhow::Result<()> {
        let (bundle, software) = software_bundle(self, id)?;
        let mut processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
        processes.stop().await?;
        software.uninstall().await?;
        let mut progress = self.integration_setups.lock();
        progress.signed_in.remove(id);
        progress.errors.remove(id);
        Ok(())
    }

    pub fn cancel_integration_sign_in(&self, id: &str) {
        self.integration_setups.sign_ins.cancel(id);
    }

    pub async fn submit_integration_code(&self, id: &str, code: &str) -> anyhow::Result<()> {
        self.integration_setups.sign_ins.submit_code(id, code).await
    }

    /// Whether agents can use the integration: its software is ready and its CLI is signed in.
    pub(crate) async fn integration_ready(&self, bundle: &Bundle) -> bool {
        let Some(installer) = self.integration_installer(bundle) else {
            return false;
        };
        installer.ready().await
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
        if ids.is_empty() {
            return;
        }
        // Installs of these wait until recovery is done, so it can't remove a new install.
        self.integration_setups
            .lock()
            .installing
            .extend(ids.iter().cloned());
        let host = self.clone();
        tokio::spawn(async move {
            for id in ids {
                if bundle(&id).is_none() {
                    let _ = tokio::fs::remove_file(host.integration_setups.marker(&id)).await;
                } else {
                    host.roll_back(&id).await;
                }
                host.integration_setups.lock().installing.remove(&id);
            }
        });
    }

    async fn set_up(&self, bundle: &'static Bundle) -> anyhow::Result<()> {
        let (_, software) = software_bundle(self, &bundle.id)?;
        let Some(login) = &bundle.login else {
            let _processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
            return software.install_or_update().await;
        };
        // Written before installing, so a restart before sign-in finishes uninstalls it.
        let marker = self.integration_setups.marker(&bundle.id);
        tokio::fs::create_dir_all(&self.integration_setups.markers).await?;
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
        if self.signed_in(bundle, login).await {
            let _ = tokio::fs::remove_file(&marker).await;
            return Ok(());
        }
        let steps = match login
            .steps
            .iter()
            .map(|args| cli_command(self, bundle, args))
            .collect::<anyhow::Result<Vec<_>>>()
        {
            Ok(steps) => steps,
            Err(error) => {
                self.roll_back(&bundle.id).await;
                return Err(error);
            }
        };
        let host = self.clone();
        self.integration_setups.sign_ins.start(
            &bundle.id,
            steps,
            login.accepts_code,
            move |result| async move {
                let id = &bundle.id;
                match result {
                    Ok(()) => {
                        host.integration_setups.remember_signed_in(id);
                        if id == "github" {
                            sprocket_workspace::github::forget_cached_credentials();
                        }
                        let _ = tokio::fs::remove_file(host.integration_setups.marker(id)).await;
                    }
                    Err(error) => {
                        host.roll_back(id).await;
                        if error != CANCELED {
                            host.integration_setups.fail(id, error);
                        }
                    }
                }
            },
        );
        Ok(())
    }

    /// Uninstalls an integration whose sign-in didn't finish. Its marker stays when that fails,
    /// so the next start tries again.
    async fn roll_back(&self, id: &str) {
        match self.uninstall_integration(id).await {
            Ok(()) => {
                let _ = tokio::fs::remove_file(self.integration_setups.marker(id)).await;
            }
            Err(error) => {
                tracing::warn!("Couldn't remove {id} after its sign-in didn't finish: {error:#}");
            }
        }
    }

    async fn signed_in(&self, bundle: &Bundle, login: &Login) -> bool {
        if self.integration_setups.recently_signed_in(&bundle.id) {
            return true;
        }
        let Ok(mut command) = cli_command(self, bundle, &login.check) else {
            return false;
        };
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let setups = self.integration_setups.clone();
        let id = bundle.id.clone();
        // Runs on its own task, so a caller with a shorter deadline still caches the result.
        tokio::spawn(async move {
            let signed_in = tokio::time::timeout(ACCOUNT_CHECK_TIMEOUT, command.status())
                .await
                .is_ok_and(|status| status.is_ok_and(|status| status.success()));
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
        let update_available = matches!(installed, SoftwareState::UpdateAvailable);
        let sign_in = self.integration_setups.sign_ins.status(&bundle.id);
        let (installing, error) = {
            let progress = self.integration_setups.lock();
            (
                progress.installing.contains(&bundle.id),
                progress.errors.get(&bundle.id).cloned(),
            )
        };
        let state = match (sign_in, installed) {
            (
                SignInStatus::Waiting {
                    url,
                    code,
                    accepts_code,
                },
                _,
            ) => SetupState::SigningIn {
                url: Some(url),
                code,
                accepts_code,
            },
            (SignInStatus::Starting, _) => SetupState::SigningIn {
                url: None,
                code: None,
                accepts_code: false,
            },
            (_, SoftwareState::Installing) => SetupState::Installing,
            _ if installing => SetupState::Installing,
            (_, SoftwareState::Retry { error }) => SetupState::Failed { error },
            (_, SoftwareState::NotInstalled) => match error {
                Some(error) => SetupState::Failed { error },
                None => SetupState::NotInstalled,
            },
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
        .and_then(|bundle| Some((bundle, host.software(bundle.installer.as_deref()?)?)))
        .with_context(|| format!("Integration '{id}' has nothing to install."))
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
