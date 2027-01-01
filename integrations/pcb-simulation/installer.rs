#[path = "installer/unpack.rs"]
mod unpack;

use std::path::{Path, PathBuf};

use futures::future::BoxFuture;

use crate::integration::Software;
use crate::tool_install::{IntegrationTool, SoftwareState};

pub struct PcbSimulationIntegration {
    tool: IntegrationTool,
}

impl PcbSimulationIntegration {
    pub(crate) fn new(data_dir: &Path) -> anyhow::Result<Self> {
        Ok(Self {
            tool: IntegrationTool::new_with_executable(
                data_dir,
                "pcb-simulation",
                include_str!("releases.json"),
                unpack::unpack,
                unpack::EXECUTABLE,
            )?,
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir()
    }
}

impl Software for PcbSimulationIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { self.tool.software_state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.tool.software_state().is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.tool.installed_version() })
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.install_or_update())
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.uninstall())
    }
}
