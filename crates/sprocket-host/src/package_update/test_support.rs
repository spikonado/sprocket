use super::*;

impl PackageUpdateManager {
    pub fn with_helper_and_timeouts(
        node: PathBuf,
        script: PathBuf,
        success_ttl: Duration,
        failure_ttl: Duration,
        check_timeout: Duration,
        install_timeout: Duration,
    ) -> Arc<Self> {
        Arc::new(Self::new(
            Some(UpdateCommand::new(node, script)),
            success_ttl,
            failure_ttl,
            check_timeout,
            install_timeout,
        ))
    }
}
