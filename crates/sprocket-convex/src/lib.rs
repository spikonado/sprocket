use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Weak};
use std::task::{Context as TaskContext, Poll, ready};
use std::time::Duration;

use anyhow::Context;
use convex::{AuthenticationToken, ConvexClient, FunctionResult, QuerySubscription, Value};
use futures::{Stream, StreamExt};
use rustls::crypto::aws_lc_rs::default_provider;
use tokio::sync::Mutex;
use tokio::sync::oneshot::error::RecvError;
use tokio::time::timeout;

mod auth;
mod decode;
mod run_status;
#[cfg(test)]
mod tests;

use auth::AuthState;
pub use decode::{
    ConvexErrorCode, convex_error_code, convex_function_error, decode_function_result,
    decode_labeled_function_result, deserialize_convex_u32, deserialize_convex_u64,
};
pub use run_status::RunStatus;

const CONVEX_RPC_TIMEOUT: Duration = Duration::from_secs(20 * 60);

/// The boolean requests a fresh JWT. Return `AuthSignedOut` only for a terminal session failure.
pub type AuthTokenFetcher =
    Arc<dyn Fn(bool) -> Pin<Box<dyn Future<Output = anyhow::Result<String>> + Send>> + Send + Sync>;

#[derive(Debug)]
pub struct AuthSignedOut;

impl std::fmt::Display for AuthSignedOut {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("authentication session is signed out")
    }
}

impl std::error::Error for AuthSignedOut {}

/// The SDK wakes every subscription on a client whenever any of its queries changes, so
/// this skips repeats of the subscription's own last result.
#[derive(Debug)]
pub struct Distinct<S> {
    results: S,
    last: Option<FunctionResult>,
}

pub type Subscription = Distinct<QuerySubscription>;

impl<S> Distinct<S> {
    pub fn new(results: S) -> Self {
        Self {
            results,
            last: None,
        }
    }
}

impl<S: Stream<Item = FunctionResult> + Unpin> Stream for Distinct<S> {
    type Item = FunctionResult;

    fn poll_next(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<Option<FunctionResult>> {
        loop {
            let Some(result) = ready!(self.results.poll_next_unpin(cx)) else {
                return Poll::Ready(None);
            };
            if self.last.as_ref() != Some(&result) {
                self.last = Some(result.clone());
                return Poll::Ready(Some(result));
            }
        }
    }
}

struct Inner {
    convex: Mutex<Option<ConvexClient>>,
    auth: Arc<AuthState>,
    deployment_url: String,
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.auth.shutdown();
    }
}

#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

impl Client {
    pub async fn new(deployment_url: &str) -> anyhow::Result<Self> {
        let _ = default_provider().install_default();
        let client = ConvexClient::new(deployment_url)
            .await
            .context("failed to initialize Convex client")?;
        let inner = Arc::new(Inner {
            convex: Mutex::new(Some(client)),
            auth: AuthState::new(),
            deployment_url: deployment_url.trim_end_matches('/').to_owned(),
        });
        let inner_weak = Arc::downgrade(&inner);
        inner.auth.set_on_apply(Arc::new(move |generation| {
            let inner_weak = inner_weak.clone();
            Box::pin(async move {
                apply_pending_token(inner_weak, generation).await;
            })
        }));
        let inner_weak = Arc::downgrade(&inner);
        inner
            .auth
            .set_on_failure(Arc::new(move |generation, error| {
                Box::pin(close_failed_connection(
                    inner_weak.clone(),
                    generation,
                    error,
                ))
            }));
        Ok(Self { inner })
    }

    /// The deployment serves HTTP actions under `/http`, so they share its URL.
    pub fn http_action_url(&self, path: &str) -> String {
        format!("{}/http{path}", self.inner.deployment_url)
    }

    pub async fn set_auth_token_fetcher(&self, fetcher: AuthTokenFetcher) -> anyhow::Result<()> {
        let mut convex = self.inner.convex.lock().await;
        let convex = convex.as_mut().context("Convex connection is closed")?;
        let generation = self.inner.auth.install(fetcher).await;
        convex
            .set_auth_callback(Some(sdk_fetcher(
                Arc::downgrade(&self.inner.auth),
                generation,
            )))
            .await;
        Ok(())
    }

    pub async fn query(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<FunctionResult> {
        self.request("query", function, |mut convex| async move {
            convex.query(function, args).await
        })
        .await
    }

    pub async fn subscribe(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<Subscription> {
        self.request("subscription", function, |mut convex| async move {
            convex.subscribe(function, args).await
        })
        .await
        .map(Distinct::new)
    }

    /// A closed client rejects all work, so callers that share one must replace it.
    pub async fn is_closed(&self) -> bool {
        self.inner.convex.lock().await.is_none()
    }

    pub async fn mutation(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<FunctionResult> {
        self.request("mutation", function, |mut convex| async move {
            convex.mutation(function, args).await
        })
        .await
    }

    pub async fn action(
        &self,
        function: &str,
        args: BTreeMap<String, Value>,
    ) -> anyhow::Result<FunctionResult> {
        self.request("action", function, |mut convex| async move {
            convex.action(function, args).await
        })
        .await
    }

    async fn request<T, F>(
        &self,
        kind: &str,
        function: &str,
        call: impl FnOnce(ConvexClient) -> F,
    ) -> anyhow::Result<T>
    where
        F: Future<Output = anyhow::Result<T>>,
    {
        self.with_auth_failure(async {
            let convex = self.connected_client().await?;
            match timeout(CONVEX_RPC_TIMEOUT, call(convex)).await {
                Ok(result) => result.map_err(|error| request_error(kind, function, error)),
                Err(_) => Err(anyhow::anyhow!("Convex {kind} {function} timed out")),
            }
        })
        .await
    }

    async fn connected_client(&self) -> anyhow::Result<ConvexClient> {
        self.inner
            .convex
            .lock()
            .await
            .clone()
            .context("Convex connection is closed")
    }

    async fn with_auth_failure<T>(
        &self,
        operation: impl Future<Output = anyhow::Result<T>>,
    ) -> anyhow::Result<T> {
        tokio::select! {
            biased;
            error = self.inner.auth.wait_for_failure() => Err(anyhow::anyhow!(error)),
            result = operation => result,
        }
    }
}

/// The SDK's errors are transport failures; function errors arrive as a `FunctionResult`.
fn request_error(kind: &str, function: &str, error: anyhow::Error) -> anyhow::Error {
    // The SDK drops a request's reply channel when its WebSocket fails while sending it, though
    // it keeps the request and resends it after reconnecting.
    if error.is::<RecvError>() {
        return anyhow::anyhow!(
            "Lost the Convex connection before {kind} {function} answered; it may still run after reconnecting"
        );
    }
    error.context(format!("Convex {kind} {function} failed"))
}

fn sdk_fetcher(auth: Weak<AuthState>, generation: u64) -> convex::AuthTokenFetcher {
    Box::new(move |force_refresh| {
        let auth = auth.clone();
        Box::pin(async move {
            let auth = auth.upgrade().context("convex client dropped")?;
            let token = match auth.resolve(generation, force_refresh).await {
                Ok(token) => token,
                Err(error) if error.is::<AuthSignedOut>() => return Ok(AuthenticationToken::None),
                Err(error) => return Err(error),
            };
            auth.arm(generation, &token).await;
            Ok(AuthenticationToken::User(token))
        })
    })
}

async fn apply_pending_token(inner: Weak<Inner>, generation: u64) {
    let Some(inner) = inner.upgrade() else {
        return;
    };
    let mut convex = inner.convex.lock().await;
    if inner.auth.generation() != generation {
        return;
    }
    let Some(convex) = convex.as_mut() else {
        return;
    };
    convex
        .set_auth_callback(Some(sdk_fetcher(Arc::downgrade(&inner.auth), generation)))
        .await;
}

async fn close_failed_connection(inner: Weak<Inner>, generation: u64, error: String) -> bool {
    let Some(inner) = inner.upgrade() else {
        return false;
    };
    let mut convex = inner.convex.lock().await;
    if inner.auth.generation() == generation {
        inner.auth.report_failure(error);
        convex.take();
        return true;
    }
    false
}
