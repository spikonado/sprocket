use axum::Router;
use axum::body::Bytes;
use axum::http::HeaderMap;
use axum::routing::MethodRouter;
use tokio::net::TcpListener;

use super::*;

async fn serve_catalog(handler: MethodRouter) -> String {
    let router = Router::new().route("/prefix/api/v1/models", handler);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{addr}/prefix")
}

#[tokio::test]
async fn public_catalog_preserves_gateway_and_ui_only_fields() {
    const CATALOG: &str = r#"{"data":[],"sprocket":{"models":[{"id":"m","futureField":true}]}}"#;
    let gateway = serve_catalog(get(|headers: HeaderMap| async move {
        if headers.contains_key(header::AUTHORIZATION) || headers.contains_key(header::COOKIE) {
            return "null";
        }
        CATALOG
    }))
    .await;
    assert_eq!(
        fetch_catalog(&gateway).await.unwrap(),
        serde_json::from_str::<serde_json::Value>(CATALOG).unwrap()
    );

    let with_credentials = gateway.replace("http://", "http://user:password@");
    assert!(fetch_catalog(&with_credentials).await.is_err());
}

#[tokio::test]
async fn rejects_oversized_catalog_even_without_content_length() {
    let gateway = serve_catalog(get(|| async {
        let chunks = [
            Bytes::from(vec![b' '; MAX_CATALOG_BYTES]),
            Bytes::from_static(b"{}"),
        ];
        Body::from_stream(futures::stream::iter(
            chunks.map(Ok::<_, std::convert::Infallible>),
        ))
    }))
    .await;
    assert!(fetch_catalog(&gateway).await.is_err());
}
