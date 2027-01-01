use super::*;

const URL: &str = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=abc";

#[test]
fn finds_the_whole_sign_in_link_with_or_without_a_hyperlink() {
    let hyperlink = format!(
        "\x1b]8;id=1;https://example.com\x07docs\x1b]8;;\x07\r\n\x1b]8;id=1cn7z5o;{URL}\x07\x1b[38;5;246m{URL}\x1b[39m\x1b]8;;\x07\r\r\n"
    );
    assert_eq!(authorize_url(&hyperlink).as_deref(), Some(URL));
    let plain = format!("\x1b[52G(c to copy)\r\r\n\x1b[38;2;168;168;168m{URL}");
    assert_eq!(authorize_url(&plain), None);
    assert_eq!(
        authorize_url(&format!("{plain}\x1b[39m\r\r\n")).as_deref(),
        Some(URL)
    );
}

#[cfg(windows)]
#[tokio::test]
async fn reads_the_sign_in_link_through_a_pseudoconsole() {
    let dir = tempfile::tempdir().unwrap();
    let executable = dir.path().join("claude.cmd");
    std::fs::write(
        &executable,
        "@echo https://claude.ai/oauth/authorize?state=abc\r\n@pause >nul\r\n",
    )
    .unwrap();

    let login = Logins::default().start(&executable).await.unwrap();

    assert_eq!(login.url, "https://claude.ai/oauth/authorize?state=abc");
}
