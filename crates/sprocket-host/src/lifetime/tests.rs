use super::*;

#[test]
fn shutdown_stops_the_host_and_rejects_new_run_guards() {
    let lifetime = HostLifetime::new();
    lifetime.shutdown.cancel();
    assert!(lifetime.is_stopping());
    assert!(lifetime.run_guard().is_err());
}
