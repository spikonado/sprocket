use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn serve(responses: Vec<Vec<u8>>) -> (Url, tokio::task::JoinHandle<Vec<String>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}/source", listener.local_addr().unwrap())).unwrap();
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for response in responses {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            let count = stream.read(&mut request).await.unwrap();
            requests.push(String::from_utf8_lossy(&request[..count]).into_owned());
            let _ = stream.write_all(&response).await;
        }
        requests
    });
    (url, task)
}

fn response(status: u16, mime: &str, body: &[u8]) -> Vec<u8> {
    let mut bytes = format!("HTTP/1.1 {status} Test\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

#[tokio::test]
async fn http_errors_report_only_the_status() {
    let cache = tempfile::tempdir().unwrap();
    for status in [404, 401, 403, 429, 503, 206] {
        let (url, server) = serve(vec![response(status, "text/plain", b"error")]).await;
        let error = fetch_github_file(
            url,
            false,
            cache.path(),
            None,
            &WorkspaceCancellation::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(
            format!("{error:#}"),
            format!("HTTP {}", reqwest::StatusCode::from_u16(status).unwrap())
        );
        assert_eq!(server.await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn http_errors_report_only_the_status_after_redirects() {
    let cache = tempfile::tempdir().unwrap();
    let (url, server) = serve(vec![
        b"HTTP/1.1 302 Found\r\nLocation: /missing.rs\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
        response(404, "text/plain", b"Not Found"),
    ])
    .await;
    let error = fetch_github_file(
        url,
        false,
        cache.path(),
        None,
        &WorkspaceCancellation::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(format!("{error:#}"), "HTTP 404 Not Found");
    assert_eq!(server.await.unwrap().len(), 2);
}

#[tokio::test]
async fn request_errors_return_the_failure_without_the_url() {
    let cache = tempfile::tempdir().unwrap();
    let (url, server) = serve(vec![b"invalid HTTP response\r\n\r\n".to_vec()]).await;
    let error = fetch_github_file(
        url.clone(),
        false,
        cache.path(),
        None,
        &WorkspaceCancellation::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.to_string(), "error sending request");
    assert!(!format!("{error:#}").contains(url.as_str()));
    assert_eq!(server.await.unwrap().len(), 1);
}

#[tokio::test]
async fn truncated_bodies_return_the_failure_without_the_url() {
    let cache = tempfile::tempdir().unwrap();
    let (url, server) = serve(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\npartial".to_vec(),
    ])
    .await;
    let error = fetch_github_file(
        url.clone(),
        false,
        cache.path(),
        None,
        &WorkspaceCancellation::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.to_string(), "error decoding response body");
    assert!(!format!("{error:#}").contains(url.as_str()));
    assert_eq!(server.await.unwrap().len(), 1);
}
