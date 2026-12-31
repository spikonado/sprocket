use std::sync::atomic::{AtomicUsize, Ordering};

use base64::Engine;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, jwk::Jwk};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::oauth::scopes;
use super::*;

impl ChatGptService {
    fn test_load(data_dir: &Path, issuer: &str) -> Arc<Self> {
        Self::load_with_issuer(data_dir, issuer).unwrap()
    }
}

const GRANTED: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const RSA_KEY: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCrZ9ZLr29AUzPN\nLs0LovbC5x+v4WOaQX9Eo4Bc709L0ShbuJx5ji/Da20c95Q1fvSMtsH7TGcKP+39\noYbghsbmZoCLp58DyyRbXlEU5/lfPefy0vuqZtIY3Ofe/89Ofe0TfxxWdRGyYn2y\n6rwWysR1jsigVFHoW7E0UKcXq24ZocAd0vWQfxABH1ydUfAMzk71PH3lMFsTbusy\nRSkrXdyHkcvPHpwEXJlsSQTr6E7RCLbtwXVuIsF6kD+NXlIjx50rCZX/gcpltAht\nRWsxrq3iKoUnnxWfCm4/Oh/20SgHoShbNEmNRcE2QIeDLdWC75tzq8IZE8p4/Yts\nUfHIC8htAgMBAAECggEAA7G6vCndT3kbmjYChFgwUlYR6EQG1gnIWO3fM+GSh3NM\nF+H8OWB3phIYKXIqlxaT5b6Aos5sQBvNoNRM6GTvP4MBDUGBG19S+scnHzi6trNK\nXwDuHKeXqqKEOtmvmaT8KZnpPfHK/lnCFMubXzBimJgJue7nTwc+4/5DA68Vseay\nCVsMLsamqTduCYPtUIDp0Qp95/qR9MQuzSluOVACgVOOBCahDP8QiSUvOI4tP/Mk\njhxv7a6FREbDPQUVZFgLxVRFwKWCz8POX8wKAr8qht85BmbhNri8ga/hdirjmEod\nowzv1wnva0agPo7EHFdvS8UYtd9DDU2B0yqzlqF1XwKBgQDXUi8qxwEeOh3z7hSu\n6wCo/bIzbmAxO43yFU4+KTZnE9dV9GRSfyeQFdSiPRLwqVzI660tArbpADu0q6fv\n/b7TYp1+mWFjtBwL0yKqqAQKveKzpHe6BwwrQjFPptT8q5c54eXDuOHIHDcRCH/w\nipz99LSIQKe/dZhmMxgnSI39PwKBgQDLybi34Sx9LJLOpDCwbOK0YjvqJBT0lrK+\nsRXXBy+8+wMqa/bgBDwZVt4po8vjV7gplvfpbclfzzxA+cJFQQzYZS+iJurDE1nL\n67V/9wMfdviLiBCAL4Sb5mZljdCIqku8Dy2On8gGSzw0vy+KVL8P0hVQr+uO8YhI\nWjTZ7wkTUwKBgDzOzNs70CkFKKhWuCid3VXcL5MuvKOque9/7NTJNr/tboaruhlC\nJ54dTCt1LAAjFDz5sbJgbd9nXXUsdQTlmBqCYw/5qPNLThBY1BV11Y5jCb7J17YF\nf35H9z0TVFr26oJCNW0MrVaiATsiN19rBeMCVGmWOMltIFjcXRna955pAoGAC6H3\nLl/nJzoNI0iSEvAUPNHCs8ndfFzB1UrMgVrCqdn2Q0yoaf8z4wpnYh8ce1y9gXpB\nqox+yz5MJTVclpFxB0U3Y90u13XaUV6iHKzf+8LRyz04G+kae7+6Jp/iwHpgGlsP\nca3DQEC5LhWfxBi0U1Xdq55vJti4u9CSZcJUVUsCgYBWOm2Ws0VruHWj4WGqylfV\nuURcTGoADEkkAohtILu9zzqh21Il0irSQVRLvxY36h4rR4w+RH9VjQi0Vg0lmmAT\nKKzQgjnyGdgHclULok7DUtZwjZ7TYOqFWp2O2al7As/uivowpvTlV2AAR7zNVcRV\n12gHMJ6qoYyS2u/dU5hR7Q==\n-----END PRIVATE KEY-----\n";

struct Shared {
    requests: Vec<String>,
    token: (u16, String),
    revoke_status: u16,
    hold_token: bool,
    hold_revoke: bool,
}

#[derive(Clone)]
struct TestProvider {
    issuer: String,
    jwks: String,
    shared: Arc<StdMutex<Shared>>,
    arrivals: Arc<AtomicUsize>,
}

impl TestProvider {
    fn requests(&self) -> Vec<String> {
        self.shared.lock().unwrap().requests.clone()
    }

    fn posts(&self, path: &str) -> Vec<String> {
        self.requests()
            .into_iter()
            .filter(|request| request.starts_with(&format!("POST {path}")))
            .collect()
    }

    fn set_revoke_status(&self, status: u16) {
        self.shared.lock().unwrap().revoke_status = status;
    }

    fn hold_token(&self, hold: bool) {
        self.shared.lock().unwrap().hold_token = hold;
    }
}

const PKCS8_RSA_PREFIX_LEN: usize = 26;

fn signing_key() -> EncodingKey {
    let der = pem_der(RSA_KEY);
    EncodingKey::from_rsa_der(&der[PKCS8_RSA_PREFIX_LEN..])
}

fn pem_der(pem: &str) -> Vec<u8> {
    let body: String = pem
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .collect();
    base64::engine::general_purpose::STANDARD
        .decode(body)
        .unwrap()
}

fn id_token(
    issuer: &str,
    client_id: &str,
    subject: &str,
    nonce: Option<&str>,
    expires_at: u64,
) -> String {
    #[derive(Serialize)]
    struct Claims<'a> {
        iss: &'a str,
        aud: &'a str,
        sub: &'a str,
        exp: u64,
        email: Option<&'a str>,
        nonce: Option<&'a str>,
    }
    let header = Header {
        alg: Algorithm::RS256,
        kid: Some("test-key".into()),
        ..Default::default()
    };
    encode(
        &header,
        &Claims {
            iss: issuer,
            aud: client_id,
            sub: subject,
            exp: expires_at,
            email: Some("agent@example.com"),
            nonce,
        },
        &signing_key(),
    )
    .unwrap()
}

fn test_jwk() -> Jwk {
    let mut jwk = Jwk::from_encoding_key(&signing_key(), Algorithm::RS256).unwrap();
    jwk.common.key_id = Some("test-key".into());
    jwk
}

async fn serve(listener: tokio::net::TcpListener, provider: TestProvider) {
    loop {
        let (mut stream, _) = listener.accept().await.unwrap();
        let provider = provider.clone();
        tokio::spawn(async move {
            let mut buffer = vec![0; 16384];
            let mut request = Vec::new();
            let header_end = loop {
                let read = stream.read(&mut buffer).await.unwrap();
                if read == 0 {
                    return;
                }
                request.extend_from_slice(&buffer[..read]);
                if let Some(end) = request.windows(4).position(|window| window == b"\r\n\r\n") {
                    break end + 4;
                }
            };
            let headers = String::from_utf8_lossy(&request[..header_end]).into_owned();
            let line = headers.lines().next().unwrap().to_owned();
            let path = line.split(' ').nth(1).unwrap().to_owned();
            let length: usize = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse().unwrap())
                })
                .unwrap_or(0);
            while request.len() < header_end + length {
                let read = stream.read(&mut buffer).await.unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            let body = String::from_utf8_lossy(&request[header_end..]).into_owned();
            let (status, response_body) = {
                let mut shared = provider.shared.lock().unwrap();
                shared.requests.push(format!("{line}\n{body}"));
                match path.as_str() {
                    "/.well-known/openid-configuration" => (
                        200,
                        format!(
                            r#"{{"issuer":"{0}","revocation_endpoint":"{0}/revoke"}}"#,
                            provider.issuer
                        ),
                    ),
                    "/.well-known/jwks.json" => (200, provider.jwks.clone()),
                    "/api/accounts/oauth/token" => shared.token.clone(),
                    "/revoke" => (shared.revoke_status, String::new()),
                    _ => panic!("unexpected provider request path {path}"),
                }
            };
            if path == "/api/accounts/oauth/token" {
                provider.arrivals.fetch_add(1, Ordering::SeqCst);
                while provider.shared.lock().unwrap().hold_token {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            }
            if path == "/revoke" {
                while provider.shared.lock().unwrap().hold_revoke {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            }
            let reason = match status {
                200 => "OK",
                400 => "Bad Request",
                429 => "Too Many Requests",
                500 => "Internal Server Error",
                _ => "Error",
            };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        });
    }
}

struct Fixture {
    service: Arc<ChatGptService>,
    provider: TestProvider,
    directory: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let issuer = format!("http://{}", listener.local_addr().unwrap());
    let provider = TestProvider {
        issuer: issuer.clone(),
        jwks: serde_json::to_string(&jsonwebtoken::jwk::JwkSet {
            keys: vec![test_jwk()],
        })
        .unwrap(),
        shared: Arc::new(StdMutex::new(Shared {
            requests: Vec::new(),
            token: (500, String::new()),
            revoke_status: 200,
            hold_token: false,
            hold_revoke: false,
        })),
        arrivals: Arc::new(AtomicUsize::new(0)),
    };
    tokio::spawn(serve(listener, provider.clone()));
    let service = ChatGptService::test_load(directory.path(), &issuer);
    Fixture {
        service,
        provider,
        directory,
    }
}

fn tokens(
    _fixture: &Fixture,
    client_id: &str,
    subject: &str,
    access: &str,
    refresh: &str,
    expires_at: u64,
) -> Tokens {
    Tokens {
        access_token: access.into(),
        refresh_token: refresh.into(),
        id_token: id_token(ISSUER, client_id, subject, None, expires_at + 3600),
        scopes: scopes(GRANTED),
        expires_at,
        earliest_refresh_at: 0,
        refresh_in_flight: false,
    }
}

fn account(connection: &str, client_id: &str, subject: &str, tokens: Option<Tokens>) -> Account {
    Account {
        connection_id: connection.into(),
        client_id: client_id.into(),
        subject: subject.into(),
        email: Some("agent@example.com".into()),
        session_id: Uuid::new_v4().to_string(),
        tokens,
        retired_refresh_tokens: Vec::new(),
    }
}

async fn insert(service: &ChatGptService, user: &str, account: Account) {
    let mut state = service.state.lock().await;
    let accounts = state.users.entry(user.to_owned()).or_default();
    accounts.accounts.push(account);
    let accounts = state.users.get(user).unwrap().clone();
    service.notify(user, &accounts);
    service.persist(&state).await.unwrap();
}

async fn insert_connected(
    fixture: &Fixture,
    user: &str,
    connection: &str,
    expires_at: u64,
) -> String {
    let account = account(
        connection,
        "client-1",
        connection,
        Some(tokens(
            fixture,
            "client-1",
            connection,
            connection,
            &format!("refresh-{connection}"),
            expires_at,
        )),
    );
    let session_id = account.session_id.clone();
    insert(&fixture.service, user, account).await;
    session_id
}

async fn stored_account(service: &ChatGptService, user: &str, connection: &str) -> Account {
    let state = service.state.lock().await;
    state.users[user]
        .accounts
        .iter()
        .find(|account| account.connection_id == connection)
        .unwrap()
        .clone()
}

#[tokio::test]
async fn load_migrates_the_selected_account_to_the_front_without_replacing_sessions() {
    let fixture = fixture().await;
    let first = insert_connected(&fixture, "user-a", "first", now() + 3600).await;
    let second = insert_connected(&fixture, "user-a", "second", now() + 3600).await;
    let third = insert_connected(&fixture, "user-a", "third", now() + 3600).await;
    let mut historical = serde_json::to_value(&*fixture.service.state.lock().await).unwrap();
    historical["users"]["user-a"]["active"] = "second".into();
    fixture
        .service
        .file
        .write(&serde_json::to_vec(&historical).unwrap())
        .unwrap();

    let migrated = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    let credentials = migrated.for_user("user-a".into());
    let primary = credentials.credential().await.unwrap();
    assert_eq!(primary.connection_id, second);
    assert_eq!(primary.access_token, "second");
    let fallback = credentials
        .fallback(vec![second.clone()])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(fallback.credential().await.unwrap().connection_id, first);
    let last = fallback
        .fallback(vec![second.clone(), first])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(last.credential().await.unwrap().connection_id, third);
    let rewritten: serde_json::Value =
        serde_json::from_slice(&migrated.file.read().unwrap().unwrap()).unwrap();
    assert!(rewritten["users"]["user-a"].get("active").is_none());
    let restarted = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    assert_eq!(
        restarted
            .for_user("user-a".into())
            .credential()
            .await
            .unwrap()
            .connection_id,
        second
    );
}

#[tokio::test]
async fn reorder_changes_the_first_account_without_invalidating_pinned_sessions() {
    let fixture = fixture().await;
    let mut first = account(
        "connection-1",
        "client-1",
        "subject-1",
        Some(tokens(
            &fixture,
            "client-1",
            "subject-1",
            "access-1",
            "refresh-1",
            now() + 3600,
        )),
    );
    first.session_id = "first-session".into();
    let mut second = account(
        "connection-2",
        "client-1",
        "subject-2",
        Some(tokens(
            &fixture,
            "client-1",
            "subject-2",
            "access-2",
            "refresh-2",
            now() + 3600,
        )),
    );
    second.session_id = "second-session".into();
    insert(&fixture.service, "user-a", first).await;
    insert(&fixture.service, "user-a", second).await;
    let credentials = fixture.service.for_user("user-a".into());
    let pinned = credentials.fallback(vec![]).await.unwrap().unwrap();
    let mut watch = credentials.connection();
    assert_eq!(watch.borrow_and_update().as_deref(), Some("first-session"));

    insert_connected(&fixture, "user-b", "other-user", now() + 3600).await;
    for order in [
        vec!["connection-2"],
        vec!["connection-2", "connection-2"],
        vec!["other-user", "connection-1"],
    ] {
        assert!(
            fixture
                .service
                .reorder("user-a", order.into_iter().map(str::to_owned).collect())
                .await
                .is_err()
        );
    }
    *fixture.service.persist_failure_after.lock().unwrap() = Some(0);
    assert!(
        fixture
            .service
            .reorder("user-a", vec!["connection-2".into(), "connection-1".into()])
            .await
            .is_err()
    );
    assert_eq!(
        credentials.credential().await.unwrap().connection_id,
        "first-session"
    );

    fixture
        .service
        .reorder("user-a", vec!["connection-2".into(), "connection-1".into()])
        .await
        .unwrap();
    watch.changed().await.unwrap();
    let session_id = watch.borrow().clone().unwrap();
    assert_eq!(session_id, "second-session");
    assert_eq!(
        credentials.credential().await.unwrap().connection_id,
        session_id
    );

    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    let state = reloaded.state.lock().await;
    assert_eq!(
        state.users["user-a"].accounts[0].connection_id,
        "connection-2"
    );
    assert_eq!(
        session(&state.users["user-a"]).as_deref(),
        Some(session_id.as_str())
    );
    drop(state);
    assert_eq!(
        pinned.connection().borrow().as_deref(),
        Some("first-session")
    );
    assert_eq!(pinned.credential().await.unwrap().access_token, "access-1");
}

#[tokio::test]
async fn fallback_uses_saved_order_and_session_ids_without_changing_order() {
    let fixture = fixture().await;
    let first = insert_connected(&fixture, "user-a", "first", now() + 3600).await;
    insert(
        &fixture.service,
        "user-a",
        account("disconnected", "client-1", "disconnected", None),
    )
    .await;
    let second = insert_connected(&fixture, "user-a", "second", now() + 3600).await;
    let third = insert_connected(&fixture, "user-a", "third", now() + 3600).await;
    insert_connected(&fixture, "user-b", "other-user", now() + 3600).await;
    let credentials = fixture.service.for_user("user-a".into());
    let first_watch = credentials.connection();
    assert_eq!(first_watch.borrow().as_deref(), Some(first.as_str()));
    let mut attempted = vec![first.clone(), "third".into()];

    let fallback = credentials
        .fallback(attempted.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        fallback.connection().borrow().as_deref(),
        Some(second.as_str())
    );
    assert_eq!(fallback.credential().await.unwrap().access_token, "second");
    attempted.push(second);
    let next = fallback.fallback(attempted.clone()).await.unwrap().unwrap();
    assert_eq!(next.credential().await.unwrap().connection_id, third);
    attempted.push(third);
    assert!(next.fallback(attempted).await.unwrap().is_none());
    assert!(
        fixture
            .service
            .for_user("unknown".into())
            .fallback(Vec::new())
            .await
            .unwrap()
            .is_none()
    );

    assert_eq!(
        credentials.credential().await.unwrap().access_token,
        "first"
    );
    assert_eq!(first_watch.borrow().as_deref(), Some(first.as_str()));
    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    assert_eq!(
        reloaded.state.lock().await.users["user-a"].accounts[0].connection_id,
        "first"
    );

    fixture
        .service
        .reorder(
            "user-a",
            vec!["third".into(), "second".into(), "first".into()],
        )
        .await
        .unwrap();
    assert_eq!(
        credentials.credential().await.unwrap().access_token,
        "third"
    );
    assert_eq!(fallback.credential().await.unwrap().access_token, "second");
    assert_eq!(next.credential().await.unwrap().access_token, "third");
}

#[tokio::test]
async fn load_forgets_legacy_signed_out_accounts_and_preserves_other_users() {
    let fixture = fixture().await;
    insert(
        &fixture.service,
        "user-a",
        account("signed-out", "client-old", "subject-old", None),
    )
    .await;
    insert(
        &fixture.service,
        "user-b",
        account(
            "connected",
            "client-current",
            "subject-current",
            Some(tokens(
                &fixture,
                "client-current",
                "subject-current",
                "access-current",
                "refresh-current",
                now() + 3600,
            )),
        ),
    )
    .await;
    let before = fixture.service.state.lock().await.clone();
    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    let state = reloaded.state.lock().await;
    assert_eq!(state.host_id, before.host_id);
    assert_eq!(state.users.len(), 1);
    assert_eq!(
        serde_json::to_value(&state.users["user-b"]).unwrap(),
        serde_json::to_value(&before.users["user-b"]).unwrap()
    );
    let disk: Store = serde_json::from_slice(
        &std::fs::read(fixture.directory.path().join("chatgpt-siwc.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(disk.users.len(), 1);
    assert_eq!(disk.host_id, before.host_id);
    assert_eq!(
        serde_json::to_value(&disk.users["user-b"]).unwrap(),
        serde_json::to_value(&before.users["user-b"]).unwrap()
    );
}

#[tokio::test]
async fn status_revokes_retained_tokens_before_forgetting_legacy_accounts() {
    for revoke_status in [200, 500] {
        let fixture = fixture().await;
        fixture.provider.set_revoke_status(revoke_status);
        let mut signed_out = account("signed-out", "client-old", "subject-old", None);
        signed_out.retired_refresh_tokens = vec!["refresh-retired".into()];
        insert(&fixture.service, "user-a", signed_out).await;

        let reloaded =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        assert_eq!(
            stored_account(&reloaded, "user-a", "signed-out")
                .await
                .retired_refresh_tokens,
            vec!["refresh-retired"]
        );
        let status = reloaded.status("user-a").await.unwrap();
        assert!(status.accounts.is_empty());
        assert_eq!(status.error.is_some(), revoke_status != 200);
        let posts = fixture.provider.posts("/revoke");
        assert!(posts[0].contains("token=refresh-retired"));
        assert!(posts[0].contains("client_id=client-old"));
        let restarted =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        assert!(restarted.state.lock().await.users.is_empty());
    }
}

#[tokio::test]
async fn sign_out_keeps_interrupted_revocations_durable_and_hidden() {
    for revoke_status in [200, 500] {
        let fixture = fixture().await;
        fixture.provider.set_revoke_status(revoke_status);
        insert(
            &fixture.service,
            "user-a",
            account(
                "connection-1",
                "client-1",
                "subject-1",
                Some(tokens(
                    &fixture,
                    "client-1",
                    "subject-1",
                    "access-1",
                    "refresh-1",
                    now() + 3600,
                )),
            ),
        )
        .await;
        let watch = fixture.service.for_user("user-a".into()).connection();
        fixture.provider.shared.lock().unwrap().hold_revoke = true;
        let sign_out = tokio::spawn({
            let service = Arc::clone(&fixture.service);
            async move { service.disconnect("user-a", "connection-1").await }
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            while fixture.provider.posts("/revoke").is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(*watch.borrow(), None);
        let restarted =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        let marker = stored_account(&restarted, "user-a", "connection-1").await;
        assert!(marker.tokens.is_none());
        assert_eq!(marker.subject, "signed-out");
        assert_eq!(marker.email, None);
        assert_eq!(marker.retired_refresh_tokens, vec!["refresh-1"]);
        assert!(
            restarted
                .for_user("user-a".into())
                .connection()
                .borrow()
                .is_none()
        );
        let interrupted =
            std::fs::read(fixture.directory.path().join("chatgpt-siwc.json")).unwrap();
        fixture.provider.shared.lock().unwrap().hold_revoke = false;
        sign_out.await.unwrap().unwrap();
        crate::profile::write_private_file(
            &fixture.directory.path().join("chatgpt-siwc.json"),
            &interrupted,
        )
        .unwrap();
        let restarted =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        let status = restarted.status("user-a").await.unwrap();
        assert!(status.accounts.is_empty());
        assert_eq!(status.error.is_some(), revoke_status != 200);
        assert!(fixture.provider.posts("/revoke").len() >= 2);
        let reloaded =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        assert!(reloaded.state.lock().await.users.is_empty());
    }
}

#[tokio::test]
async fn sign_out_revokes_when_account_removal_cannot_be_saved() {
    for revoke_status in [200, 500] {
        let fixture = fixture().await;
        fixture.provider.set_revoke_status(revoke_status);
        insert(
            &fixture.service,
            "user-a",
            account(
                "connection-1",
                "client-1",
                "subject-1",
                Some(tokens(
                    &fixture,
                    "client-1",
                    "subject-1",
                    "access-1",
                    "refresh-1",
                    now() + 3600,
                )),
            ),
        )
        .await;
        let watch = fixture.service.for_user("user-a".into()).connection();
        *fixture.service.persist_failure_after.lock().unwrap() = Some(1);
        let error = fixture
            .service
            .disconnect("user-a", "connection-1")
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("Could not save local ChatGPT credentials"));
        assert_eq!(
            error.contains("could not be confirmed"),
            revoke_status != 200
        );
        assert_eq!(*watch.borrow(), None);
        let revocations = fixture.provider.posts("/revoke");
        assert!(revocations[0].contains("token=refresh-1"));
        let status = fixture.service.status("user-a").await.unwrap();
        assert!(status.accounts.is_empty());
        let reloaded =
            ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
        assert!(reloaded.state.lock().await.users.is_empty());
    }
}

#[tokio::test]
async fn legacy_revocation_does_not_block_other_users_credentials() {
    let fixture = fixture().await;
    let mut signed_out = account("signed-out", "client-old", "subject-old", None);
    signed_out.retired_refresh_tokens = vec!["refresh-retired".into()];
    insert(&fixture.service, "user-a", signed_out).await;
    insert(
        &fixture.service,
        "user-b",
        account(
            "healthy",
            "client-current",
            "subject-current",
            Some(tokens(
                &fixture,
                "client-current",
                "subject-current",
                "access-current",
                "refresh-current",
                now() + 3600,
            )),
        ),
    )
    .await;
    fixture.provider.shared.lock().unwrap().hold_revoke = true;
    let cleanup = tokio::spawn({
        let service = Arc::clone(&fixture.service);
        async move { service.status("user-a").await }
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while fixture.provider.posts("/revoke").is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let access = tokio::time::timeout(Duration::from_secs(1), fixture.service.access("user-b"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(access.access_token, "access-current");
    fixture.provider.shared.lock().unwrap().hold_revoke = false;
    assert!(cleanup.await.unwrap().unwrap().accounts.is_empty());
}

#[tokio::test]
async fn disconnect_preserves_order_and_exposes_the_next_connected_account() {
    let fixture = fixture().await;
    for connection in ["connection-1", "connection-2", "connection-3"] {
        insert(
            &fixture.service,
            "user-a",
            account(
                connection,
                connection,
                connection,
                Some(tokens(
                    &fixture,
                    connection,
                    connection,
                    connection,
                    connection,
                    now() + 3600,
                )),
            ),
        )
        .await;
    }
    let credentials = fixture.service.for_user("user-a".into());
    let watch = credentials.connection();
    let session = watch.borrow().clone();
    fixture
        .service
        .disconnect("user-a", "connection-2")
        .await
        .unwrap();
    assert_eq!(*watch.borrow(), session);
    let before = fixture.service.state.lock().await.users["user-a"].clone();
    assert_eq!(before.accounts.len(), 2);
    assert_eq!(before.accounts[0].connection_id, "connection-1");

    fixture
        .service
        .disconnect("user-a", "connection-1")
        .await
        .unwrap();
    assert_eq!(
        watch.borrow().as_deref(),
        Some(before.accounts[1].session_id.as_str())
    );
    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    let state = reloaded.state.lock().await;
    let accounts = &state.users["user-a"];
    assert_eq!(accounts.accounts.len(), 1);
    assert_eq!(
        serde_json::to_value(&accounts.accounts[0]).unwrap(),
        serde_json::to_value(&before.accounts[1]).unwrap()
    );
    let status = fixture.service.status("user-a").await.unwrap();
    assert_eq!(status.accounts.len(), 1);
    assert_eq!(status.accounts[0].connection_id, "connection-3");
}

#[tokio::test]
async fn disconnect_revokes_and_forgets_the_account_across_restart() {
    let fixture = fixture().await;
    insert(
        &fixture.service,
        "user-a",
        account(
            "connection-1",
            "client-1",
            "subject-1",
            Some(tokens(
                &fixture,
                "client-1",
                "subject-1",
                "access-1",
                "refresh-1",
                now() + 3600,
            )),
        ),
    )
    .await;
    let credentials = fixture.service.for_user("user-a".into());
    let mut watch = credentials.connection();
    watch.borrow_and_update();

    let warning = fixture
        .service
        .disconnect("user-a", "connection-1")
        .await
        .unwrap();
    assert_eq!(warning, None);
    assert_eq!(*watch.borrow(), None);
    assert!(fixture.service.state.lock().await.users.is_empty());
    let status = fixture.service.status("user-a").await.unwrap();
    assert!(status.accounts.is_empty());

    let revocations = fixture.provider.posts("/revoke");
    assert_eq!(revocations.len(), 1, "disconnect must attempt revocation");
    assert!(revocations[0].contains("token=refresh-1"));
    assert!(revocations[0].contains("client_id=client-1"));
    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    assert!(reloaded.state.lock().await.users.is_empty());
}

#[tokio::test]
async fn refresh_timeout_preserves_refresh_credentials_for_retry() {
    let mut fixture = fixture().await;
    Arc::get_mut(&mut fixture.service).unwrap().client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_millis(200))
        .build()
        .unwrap();
    insert(
        &fixture.service,
        "user-a",
        account(
            "connection-1",
            "client-1",
            "subject-1",
            Some(tokens(
                &fixture,
                "client-1",
                "subject-1",
                "access-old",
                "refresh-old",
                now() - 10,
            )),
        ),
    )
    .await;
    fixture.provider.hold_token(true);
    assert!(
        fixture
            .service
            .access("user-a")
            .await
            .err()
            .unwrap()
            .to_string()
            .contains("timed out")
    );
    let reloaded = ChatGptService::test_load(fixture.directory.path(), &fixture.provider.issuer);
    let stored = stored_account(&reloaded, "user-a", "connection-1").await;
    assert_eq!(stored.tokens.as_ref().unwrap().refresh_token, "refresh-old");
    assert!(!stored.tokens.unwrap().refresh_in_flight);
}
