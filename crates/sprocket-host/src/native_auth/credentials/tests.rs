use super::*;

struct TestKeyring {
    token: std::sync::Mutex<Option<String>>,
    error: Option<fn() -> keyring::Error>,
}

impl TestKeyring {
    fn available(token: Option<&str>) -> Self {
        Self {
            token: std::sync::Mutex::new(token.map(str::to_string)),
            error: None,
        }
    }

    fn failing(error: fn() -> keyring::Error) -> Self {
        Self {
            token: std::sync::Mutex::new(None),
            error: Some(error),
        }
    }

    fn check(&self) -> anyhow::Result<()> {
        match self.error {
            Some(error) => Err(error()).context("keyring operation failed"),
            None => Ok(()),
        }
    }
}

impl RefreshTokenStore for TestKeyring {
    fn load(&self) -> anyhow::Result<Option<String>> {
        self.check()?;
        Ok(self.token.lock().unwrap().clone())
    }

    fn save(&self, token: &str) -> anyhow::Result<CredentialStore> {
        self.check()?;
        *self.token.lock().unwrap() = Some(token.to_string());
        Ok(CredentialStore::Keyring)
    }

    fn clear(&self) -> anyhow::Result<()> {
        self.check()?;
        *self.token.lock().unwrap() = None;
        Ok(())
    }
}

fn with_keyring(dir: &Path, keyring: TestKeyring) -> ProfileCredentials {
    let mut store = ProfileCredentials::new("https://test.convex.cloud", dir);
    store.keyring = Box::new(keyring);
    store
}

fn unavailable() -> keyring::Error {
    keyring::Error::PlatformFailure(std::io::Error::other("disconnected").into())
}

#[test]
fn automatic_storage_keeps_using_an_available_keyring() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(dir.path(), TestKeyring::available(None));
    assert!(store.load().unwrap().is_none());
    assert_eq!(
        store.save("keyring-session").unwrap(),
        CredentialStore::Keyring
    );
    assert_eq!(store.load().unwrap().as_deref(), Some("keyring-session"));
    assert_eq!(store.selected().unwrap(), None);
    assert!(!store.token_path().exists());
    store.clear().unwrap();
    assert!(store.load().unwrap().is_none());
}

#[test]
fn unavailable_keyring_allows_sign_in_and_persists_file_storage() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    assert!(store.load().unwrap().is_none());
    assert_eq!(store.save("signed-in").unwrap(), CredentialStore::File);
    assert_eq!(store.selected().unwrap(), Some(CredentialStore::File));

    let restarted = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    assert_eq!(restarted.load().unwrap().as_deref(), Some("signed-in"));
    restarted.save("rotated").unwrap();
    assert_eq!(store.load().unwrap().as_deref(), Some("rotated"));
    restarted.clear().unwrap();
    assert!(store.load().unwrap().is_none());
}

#[test]
fn unavailable_keyring_fails_sign_out_and_keeps_automatic_selection() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    assert!(store.clear().is_err());
    assert_eq!(store.selected().unwrap(), None);
}

#[test]
fn temporary_keyring_read_failure_does_not_change_storage_selection() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    assert!(store.load().unwrap().is_none());
    assert_eq!(store.selected().unwrap(), None);
    store.keyring = Box::new(TestKeyring::available(Some("existing-keyring-session")));
    assert_eq!(
        store.load().unwrap().as_deref(),
        Some("existing-keyring-session")
    );
}

#[test]
fn explicit_keyring_selection_is_persisted_and_stays_strict() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    store.select(CredentialStore::Keyring).unwrap();
    assert_eq!(store.selected().unwrap(), Some(CredentialStore::Keyring));
    assert!(store.load().is_err());
    assert!(store.save("token").is_err());
    assert!(store.clear().is_err());
    assert!(!store.token_path().exists());
}

#[test]
fn keyring_data_errors_are_reported_without_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(
        dir.path(),
        TestKeyring::failing(|| keyring::Error::BadEncoding(vec![0xff])),
    );
    assert!(store.load().is_err());
    assert!(store.save("token").is_err());
    assert!(store.clear().is_err());
    assert_eq!(store.selected().unwrap(), None);
    assert!(!store.token_path().exists());
}

#[test]
fn failed_fallback_write_keeps_automatic_selection() {
    let dir = tempfile::tempdir().unwrap();
    let store = with_keyring(dir.path(), TestKeyring::failing(unavailable));
    std::fs::create_dir_all(store.token_path()).unwrap();
    std::fs::write(store.token_path().join("occupied"), b"").unwrap();
    assert!(store.save("token").is_err());
    assert_eq!(store.selected().unwrap(), None);
}
