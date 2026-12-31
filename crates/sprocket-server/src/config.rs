use std::path::PathBuf;

use anyhow::Context;
use clap::Parser;

use crate::repo_env::compile_time_env_var;
use crate::static_dir::resolve_static_dir;

include!(concat!(env!("OUT_DIR"), "/ports.rs"));
pub const SESSION_COOKIE_NAME: &str = "sprocket_session";

#[derive(Debug, Clone, Parser)]
#[command(about = "Local Sprocket server options")]
pub struct ServerConfig {
    #[arg(long, env = "SPROCKET_HOST", default_value = "127.0.0.1")]
    pub host: String,

    #[arg(long, env = "SPROCKET_PORT", default_value_t = DEFAULT_PORT)]
    pub port: u16,

    #[arg(long, env = "SPROCKET_DATA_DIR")]
    pub data_dir: Option<PathBuf>,

    #[arg(long, env = "SPROCKET_STATIC_DIR")]
    pub static_dir: Option<PathBuf>,

    /// Serve only the local API (no bundled web app). Use with `bun run dev`.
    #[arg(long, env = "SPROCKET_API_ONLY")]
    pub api_only: bool,

    /// Convex deployment URL for the local agent runtime.
    #[arg(long, env = "PUBLIC_CONVEX_URL")]
    pub convex_deployment_url: Option<String>,
}

fn required_url(flag: Option<&str>, name: &str) -> anyhow::Result<String> {
    let env = std::env::var(name).ok();
    [flag, env.as_deref(), compile_time_env_var(name)]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|url| !url.is_empty())
        .map(str::to_owned)
        .with_context(|| format!("{name} must be set for the local agent runtime"))
}

impl ServerConfig {
    pub fn resolve_convex_deployment_url(&self) -> anyhow::Result<String> {
        required_url(self.convex_deployment_url.as_deref(), "PUBLIC_CONVEX_URL")
    }

    pub fn resolve_model_gateway_url(&self) -> anyhow::Result<String> {
        required_url(None, "PUBLIC_MODEL_GATEWAY_URL")
    }

    pub fn bind_address(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    pub fn listen_url(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    pub fn resolve_data_dir(&self) -> PathBuf {
        let path = self.data_dir.clone().unwrap_or_else(default_data_dir);

        canonicalize_data_dir(path)
    }

    pub fn resolve_static_dir(&self) -> Option<PathBuf> {
        if self.api_only {
            return None;
        }

        resolve_static_dir(self.static_dir.clone())
    }
}

fn default_data_dir() -> PathBuf {
    sprocket_workspace::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".sprocket")
}

fn canonicalize_data_dir(path: PathBuf) -> PathBuf {
    let resolved = if path.is_absolute() {
        path
    } else if let Ok(cwd) = std::env::current_dir() {
        cwd.join(path)
    } else {
        path
    };

    resolved.canonicalize().unwrap_or(resolved)
}
