use super::*;
use std::thread;

#[test]
fn concurrent_first_load_shares_one_pairing_credential() {
    let temp_dir = std::env::temp_dir().join(format!("sprocket-auth-race-{}", Uuid::new_v4()));
    let joiners: Vec<_> = (0..8)
        .map(|_| {
            let dir = temp_dir.clone();
            thread::spawn(move || {
                AuthState::load(&dir)
                    .expect("auth state")
                    .pairing_credential()
                    .to_string()
            })
        })
        .collect();
    let credentials: Vec<_> = joiners
        .into_iter()
        .map(|worker| worker.join().expect("join"))
        .collect();
    let first = credentials[0].as_str();
    assert!(credentials.iter().all(|credential| credential == first));
    assert_eq!(
        read_pairing_credential(&temp_dir).unwrap().as_deref(),
        Some(first)
    );
    let _ = fs::remove_dir_all(temp_dir);
}

#[tokio::test]
async fn account_scoped_access_requires_the_bound_session_user() {
    let temp_dir = std::env::temp_dir().join(format!("sprocket-auth-test-{}", Uuid::new_v4()));
    let auth = AuthState::load(&temp_dir).expect("auth state");
    let (_, session_token) = auth
        .bootstrap_browser_session(true)
        .await
        .expect("bootstrap should succeed");

    assert!(
        auth.require_session_user(&session_token, "user-1")
            .await
            .unwrap_err()
            .to_string()
            .contains("sign in again")
    );
    auth.bind_session_user(&session_token, "user-1")
        .await
        .unwrap();
    auth.require_session_user(&session_token, "user-1")
        .await
        .unwrap();
    assert_eq!(
        auth.require_session_user(&session_token, "user-2")
            .await
            .unwrap_err()
            .to_string(),
        "local session belongs to a different user"
    );
    assert_eq!(
        auth.bind_session_user(&session_token, "user-2")
            .await
            .unwrap_err()
            .to_string(),
        "local session belongs to a different user"
    );

    let reloaded = AuthState::load(&temp_dir).expect("reloaded auth state");
    reloaded
        .require_session_user(&session_token, "user-1")
        .await
        .unwrap();
    let _ = fs::remove_dir_all(temp_dir);
}

#[tokio::test]
async fn owner_changes_unbind_other_accounts_without_binding_new_sessions() {
    let directory = tempfile::tempdir().unwrap();
    let auth = AuthState::load(directory.path()).unwrap();
    let (_, bound) = auth.bootstrap_browser_session(true).await.unwrap();
    let (_, unbound) = auth.bootstrap_browser_session(true).await.unwrap();
    auth.bind_session_user(&bound, "user-1").await.unwrap();

    auth.unbind_sessions_not_owned_by(Some("user-1"))
        .await
        .unwrap();
    auth.require_session_user(&bound, "user-1").await.unwrap();
    assert!(!auth.session_has_user(&unbound).await);

    auth.unbind_sessions_not_owned_by(Some("user-2"))
        .await
        .unwrap();
    assert!(!auth.session_has_user(&bound).await);
    assert!(!auth.session_has_user(&unbound).await);
    auth.bind_session_user(&bound, "user-2").await.unwrap();

    auth.unbind_sessions_not_owned_by(None).await.unwrap();
    assert!(!auth.session_has_user(&bound).await);
}
