use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn serve(responses: Vec<Vec<u8>>) -> (Url, tokio::task::JoinHandle<Vec<String>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!(
        "http://{}/docs/start?lang=en#intro",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for response in responses {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = [0; 4096];
            let count = stream.read(&mut bytes).await.unwrap();
            requests.push(String::from_utf8_lossy(&bytes[..count]).into_owned());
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

#[test]
fn documentation_roots_also_probe_index_markdown() {
    for (source, expected) in [
        (
            "https://developers.cloudflare.com/tunnel/",
            [
                "https://developers.cloudflare.com/tunnel.md",
                "https://developers.cloudflare.com/tunnel/index.md",
            ],
        ),
        (
            "https://developers.cloudflare.com/tunnel",
            [
                "https://developers.cloudflare.com/tunnel.md",
                "https://developers.cloudflare.com/tunnel/index.md",
            ],
        ),
        (
            "https://example.com/docs/?q=a%26b#heading",
            [
                "https://example.com/docs.md?q=a%26b",
                "https://example.com/docs/index.md?q=a%26b",
            ],
        ),
        (
            "https://example.com/",
            ["https://example.com/.md", "https://example.com/index.md"],
        ),
    ] {
        assert_eq!(
            markdown_urls(Url::parse(source).unwrap())
                .iter()
                .map(Url::as_str)
                .collect::<Vec<_>>(),
            expected
        );
    }
    assert_eq!(
        markdown_urls(Url::parse("https://example.com/README.MD?raw=true").unwrap())
            .iter()
            .map(Url::as_str)
            .collect::<Vec<_>>(),
        ["https://example.com/README.MD?raw=true"]
    );
}

#[tokio::test]
async fn index_markdown_is_used_when_the_suffixed_path_is_missing() {
    let (mut url, server) = serve(vec![
        response(404, "text/plain", b"Not found"),
        response(200, "text/markdown", b"# Tunnel"),
    ])
    .await;
    url.set_path("/tunnel/");
    let result = try_markdown_url(url, &WorkspaceCancellation::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result["markdown"], "# Tunnel");
    assert!(
        result["url"]
            .as_str()
            .unwrap()
            .ends_with("/tunnel/index.md?lang=en")
    );
    let requests = server.await.unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0].starts_with("GET /tunnel.md?lang=en HTTP/1.1"));
    assert!(requests[1].starts_with("GET /tunnel/index.md?lang=en HTTP/1.1"));
}
