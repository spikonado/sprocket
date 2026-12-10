use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, watch};
use tokio_util::sync::CancellationToken;

use crate::Host;
use crate::device_sign_in::{DeviceSignIns, LoginInput, SignInStatus};
use crate::integration::bundle;

const SETUP_TIMEOUT: Duration = Duration::from_secs(20 * 60);

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct IntegrationSetup {
    pub id: String,
    #[serde(flatten)]
    pub status: SetupStatus,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SetupStatus {
    Installing,
    SigningIn,
    Waiting {
        url: String,
        code: Option<String>,
        #[serde(rename = "inputPrompt", skip_serializing_if = "Option::is_none")]
        input_prompt: Option<String>,
    },
    AwaitingRemote,
    Completed,
    Failed {
        error: String,
    },
}

impl SetupStatus {
    fn terminal(&self) -> bool {
        matches!(self, Self::Completed | Self::Failed { .. })
    }
}

enum Execution {
    Recovering,
    Running {
        cancel: CancellationToken,
        changes: watch::Sender<IntegrationSetup>,
    },
    Finished,
}

struct Entry {
    setup: IntegrationSetup,
    execution: Execution,
}

pub(crate) struct IntegrationSetups {
    path: PathBuf,
    entries: Mutex<BTreeMap<String, Entry>>,
    sign_ins: Arc<DeviceSignIns>,
    operations: BTreeMap<&'static str, Mutex<()>>,
}

impl IntegrationSetups {
    pub(crate) fn load(data_dir: &Path) -> anyhow::Result<Self> {
        let path = data_dir.join("integration-setups.json");
        let pending: BTreeMap<String, IntegrationSetup> = match std::fs::read(&path) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).context("read pending integration setups")?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(error) => return Err(error.into()),
        };
        Ok(Self {
            path,
            entries: Mutex::new(
                pending
                    .into_iter()
                    .map(|(id, setup)| {
                        (
                            id,
                            Entry {
                                setup,
                                execution: Execution::Recovering,
                            },
                        )
                    })
                    .collect(),
            ),
            sign_ins: Arc::default(),
            operations: crate::integration::bundles()
                .iter()
                .filter(|bundle| bundle.installer.is_some())
                .map(|bundle| (bundle.id.as_str(), Mutex::new(())))
                .collect(),
        })
    }

    fn save(&self, entries: &BTreeMap<String, Entry>) -> anyhow::Result<()> {
        let pending: BTreeMap<_, _> = entries
            .iter()
            .filter(|(_, entry)| !matches!(entry.execution, Execution::Finished))
            .map(|(id, entry)| (id, &entry.setup))
            .collect();
        crate::profile::write_private_file(&self.path, &serde_json::to_vec(&pending)?)
    }

    pub(crate) async fn active(&self, id: &str) -> bool {
        self.entries
            .lock()
            .await
            .get(id)
            .is_some_and(|entry| !matches!(entry.execution, Execution::Finished))
    }

    pub(crate) async fn operation(
        &self,
        id: &str,
    ) -> anyhow::Result<tokio::sync::MutexGuard<'_, ()>> {
        Ok(self
            .operations
            .get(id)
            .context("integration has no local installer")?
            .lock()
            .await)
    }

    async fn update(&self, id: &str, status: SetupStatus) -> anyhow::Result<()> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get_mut(id)
            .context("integration setup disappeared")?;
        entry.setup.status = status;
        if let Execution::Running { changes, .. } = &entry.execution {
            changes.send_replace(entry.setup.clone());
        }
        Ok(())
    }

    async fn finish(&self, id: &str, status: SetupStatus) -> anyhow::Result<()> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get_mut(id)
            .context("integration setup disappeared")?;
        let previous = std::mem::replace(&mut entry.execution, Execution::Finished);
        if let Err(error) = self.save(&entries) {
            entries.get_mut(id).expect("setup exists").execution = previous;
            return Err(error);
        }
        let entry = entries.get_mut(id).expect("setup exists");
        entry.setup.status = status;
        if let Execution::Running { changes, .. } = previous {
            changes.send_replace(entry.setup.clone());
        }
        Ok(())
    }

    async fn mark_recovering(&self, id: &str, error: String) {
        let mut entries = self.entries.lock().await;
        if let Some(entry) = entries.get_mut(id) {
            entry.setup.status = SetupStatus::Failed { error };
            let previous = std::mem::replace(&mut entry.execution, Execution::Recovering);
            if let Execution::Running { changes, .. } = previous {
                changes.send_replace(entry.setup.clone());
            }
        }
    }
}

impl Host {
    pub async fn integration_setup(&self, id: &str) -> Option<IntegrationSetup> {
        self.integration_setups
            .entries
            .lock()
            .await
            .get(id)
            .map(|entry| entry.setup.clone())
    }

    pub async fn start_integration_setup(&self, id: &str) -> anyhow::Result<IntegrationSetup> {
        let _operation = self.integration_setups.operation(id).await?;
        self.integration_software_status(id).await?;
        let mut entries = self.integration_setups.entries.lock().await;
        if let Some(entry) = entries.get(id)
            && !matches!(entry.execution, Execution::Finished)
        {
            return Ok(entry.setup.clone());
        }
        let setup = IntegrationSetup {
            id: uuid::Uuid::new_v4().to_string(),
            status: SetupStatus::Installing,
        };
        let cancel = CancellationToken::new();
        let (changes, _) = watch::channel(setup.clone());
        entries.insert(
            id.to_string(),
            Entry {
                setup: setup.clone(),
                execution: Execution::Running {
                    cancel: cancel.clone(),
                    changes,
                },
            },
        );
        if let Err(error) = self.integration_setups.save(&entries) {
            entries.remove(id);
            return Err(error);
        }
        let host = self.clone();
        let id = id.to_string();
        let setup_id = setup.id.clone();
        tokio::spawn(async move { host.run_integration_setup(&id, &setup_id, cancel).await });
        Ok(setup)
    }

    pub async fn complete_integration_setup(
        &self,
        id: &str,
        setup_id: &str,
    ) -> anyhow::Result<IntegrationSetup> {
        let mut entries = self.integration_setups.entries.lock().await;
        let entry = entries.get_mut(id).context("integration setup not found")?;
        ensure!(
            entry.setup.id == setup_id,
            "integration setup has been replaced"
        );
        if matches!(entry.setup.status, SetupStatus::Completed) {
            return Ok(entry.setup.clone());
        }
        ensure!(
            matches!(entry.execution, Execution::Running { .. })
                && matches!(entry.setup.status, SetupStatus::AwaitingRemote),
            "integration is not waiting for remote authorization"
        );
        if let Execution::Running { cancel, .. } = &entry.execution {
            ensure!(!cancel.is_cancelled(), "integration setup was canceled");
        }
        let previous = std::mem::replace(&mut entry.execution, Execution::Finished);
        if let Err(error) = self.integration_setups.save(&entries) {
            entries.get_mut(id).expect("setup exists").execution = previous;
            return Err(error);
        }
        let entry = entries.get_mut(id).expect("setup exists");
        entry.setup.status = SetupStatus::Completed;
        if let Execution::Running { changes, .. } = previous {
            changes.send_replace(entry.setup.clone());
        }
        Ok(entry.setup.clone())
    }

    pub async fn cancel_integration_setup(
        &self,
        id: &str,
        setup_id: &str,
    ) -> anyhow::Result<IntegrationSetup> {
        let mut changes = {
            let entries = self.integration_setups.entries.lock().await;
            let entry = entries.get(id).context("integration setup not found")?;
            ensure!(
                entry.setup.id == setup_id,
                "integration setup has been replaced"
            );
            match &entry.execution {
                Execution::Running { cancel, changes } => {
                    let receiver = changes.subscribe();
                    cancel.cancel();
                    receiver
                }
                Execution::Finished => return Ok(entry.setup.clone()),
                Execution::Recovering => anyhow::bail!("integration cleanup is still running"),
            }
        };
        loop {
            let setup = changes.borrow_and_update().clone();
            if setup.status.terminal() {
                return Ok(setup);
            }
            changes
                .changed()
                .await
                .context("integration setup stopped")?;
        }
    }

    pub async fn submit_integration_setup_input(
        &self,
        id: &str,
        setup_id: &str,
        value: &str,
    ) -> anyhow::Result<IntegrationSetup> {
        let mut entries = self.integration_setups.entries.lock().await;
        let entry = entries.get_mut(id).context("integration setup not found")?;
        ensure!(
            entry.setup.id == setup_id,
            "integration setup has been replaced"
        );
        ensure!(
            matches!(entry.execution, Execution::Running { .. }),
            "integration setup is not running"
        );
        if let Execution::Running { cancel, .. } = &entry.execution {
            ensure!(!cancel.is_cancelled(), "integration setup was canceled");
        }
        self.integration_setups
            .sign_ins
            .submit_input(id, value.trim())?;
        if let SetupStatus::Waiting { input_prompt, .. } = &mut entry.setup.status {
            *input_prompt = None;
        }
        Ok(entry.setup.clone())
    }

    async fn run_integration_setup(&self, id: &str, setup_id: &str, cancel: CancellationToken) {
        // Do not drop an installer while it is writing files that rollback must remove.
        let installed = self.install_integration_software(id).await;
        let result = if let Err(error) = installed {
            Ok(Err(error))
        } else {
            tokio::time::timeout(SETUP_TIMEOUT, self.authorize_integration_setup(id, &cancel)).await
        };
        let error = match result {
            Ok(Ok(())) => return,
            Ok(Err(error)) => format!("{error:#}"),
            Err(_) => "Installation sign-in timed out.".to_string(),
        };
        {
            let entries = self.integration_setups.entries.lock().await;
            let Some(entry) = entries.get(id).filter(|entry| entry.setup.id == setup_id) else {
                return;
            };
            let Execution::Running { cancel, .. } = &entry.execution else {
                return;
            };
            cancel.cancel();
        }
        self.stop_integration_login(id).await;
        match self.uninstall_integration_software(id).await {
            Ok(()) => {
                if let Err(error) = self
                    .integration_setups
                    .finish(id, SetupStatus::Failed { error })
                    .await
                {
                    tracing::error!("Could not save integration {id} rollback: {error:#}");
                    self.integration_setups
                        .mark_recovering(
                            id,
                            format!("Could not save installation rollback: {error:#}"),
                        )
                        .await;
                }
            }
            Err(cleanup) => {
                let error = format!("{error} Could not uninstall: {cleanup:#}");
                self.integration_setups.mark_recovering(id, error).await;
            }
        }
    }

    async fn authorize_integration_setup(
        &self,
        id: &str,
        cancel: &CancellationToken,
    ) -> anyhow::Result<()> {
        ensure!(!cancel.is_cancelled(), "Installation was canceled.");
        tokio::select! {
            result = self.authorize_integration_cli(id) => result?,
            _ = cancel.cancelled() => anyhow::bail!("Sign-in was canceled."),
        }
        if !bundle(id)
            .context("integration not found")?
            .has_remote_mcp()
        {
            return self
                .integration_setups
                .finish(id, SetupStatus::Completed)
                .await;
        }
        self.integration_setups
            .update(id, SetupStatus::AwaitingRemote)
            .await?;
        let mut changes = {
            let entries = self.integration_setups.entries.lock().await;
            let entry = entries.get(id).context("integration setup disappeared")?;
            if matches!(entry.setup.status, SetupStatus::Completed) {
                return Ok(());
            }
            let Execution::Running { changes, .. } = &entry.execution else {
                anyhow::bail!("integration setup stopped");
            };
            changes.subscribe()
        };
        loop {
            if matches!(changes.borrow_and_update().status, SetupStatus::Completed) {
                return Ok(());
            }
            tokio::select! {
                result = changes.changed() => result.context("integration setup stopped")?,
                _ = cancel.cancelled() => anyhow::bail!("Sign-in was canceled."),
            }
        }
    }

    async fn authorize_integration_cli(&self, id: &str) -> anyhow::Result<()> {
        self.integration_setups
            .update(id, SetupStatus::SigningIn)
            .await?;
        let status = match id {
            "github" => {
                use crate::integration::Installer;
                if self.github.ready().await {
                    return Ok(());
                }
                self.github.start_sign_in("github.com").await
            }
            "vercel" => {
                if matches!(
                    self.vercel.status().await.account,
                    crate::vercel_integration::Account::SignedIn { .. }
                ) {
                    return Ok(());
                }
                self.vercel.start_sign_in().await
            }
            _ => {
                let Some(login) = self.integration_login_command(id).await? else {
                    return Ok(());
                };
                self.integration_setups.sign_ins.start_login(
                    id,
                    login.command,
                    match id {
                        "aws" => Some(LoginInput {
                            prompt: "AWS authorization code",
                            marker: "enter the authorization code",
                        }),
                        "google-cloud" => Some(LoginInput {
                            prompt: "Authorization code",
                            marker: "enter authorization code",
                        }),
                        "supabase" => Some(LoginInput {
                            prompt: "Supabase access token",
                            marker: "access token",
                        }),
                        _ => None,
                    },
                    if id == "supabase" {
                        Some(SignInStatus::Waiting {
                            url: "https://supabase.com/dashboard/account/tokens".into(),
                            code: None,
                        })
                    } else {
                        login.initial_prompt
                    },
                    |_| async {},
                )
            }
        };
        let mut next = status;
        loop {
            match next {
                SignInStatus::Idle => return Ok(()),
                SignInStatus::Failed { error } => anyhow::bail!(error),
                SignInStatus::Waiting { url, code } => {
                    self.integration_setups
                        .update(
                            id,
                            SetupStatus::Waiting {
                                url,
                                code,
                                input_prompt: self.integration_setups.sign_ins.input_prompt(id),
                            },
                        )
                        .await?
                }
                SignInStatus::Starting => {}
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            next = match id {
                "github" => self.github.sign_in_status("github.com"),
                "vercel" => self.vercel.sign_in_status(),
                _ => self.integration_setups.sign_ins.status(id),
            };
        }
    }

    async fn stop_integration_login(&self, id: &str) {
        match id {
            "github" => {
                self.github.cancel_sign_in("github.com");
            }
            "vercel" => {
                self.vercel.cancel_sign_in();
            }
            _ => {
                self.integration_setups.sign_ins.cancel_and_wait(id).await;
            }
        }
    }

    pub(crate) fn recover_integration_setups(&self) -> tokio::task::JoinHandle<()> {
        let host = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(60));
            loop {
                interval.tick().await;
                let ids: Vec<_> = host
                    .integration_setups
                    .entries
                    .lock()
                    .await
                    .iter()
                    .filter(|(_, entry)| matches!(entry.execution, Execution::Recovering))
                    .map(|(id, _)| id.clone())
                    .collect();
                for id in ids {
                    let Ok(_operation) = host.integration_setups.operation(&id).await else {
                        continue;
                    };
                    match host.uninstall_integration_software(&id).await {
                        Ok(()) => {
                            if let Err(error) = host.integration_setups.finish(&id, SetupStatus::Failed { error: "Installation was interrupted. Install again to sign in.".into() }).await {
                                tracing::warn!("Could not save {id} recovery: {error:#}");
                            }
                        }
                        Err(error) => tracing::warn!("Could not roll back {id} setup: {error:#}"),
                    }
                }
            }
        })
    }
}

#[cfg(test)]
mod tests;
