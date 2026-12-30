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

#[test]
fn reads_cursor_moves_as_spaces() {
    let raw = "\x1b[2GPaste\x1b[8Gcode\x1b[13Ghere\x1b]8;;\x07\r\r\n\x1b[38;5;153mPress \x1b[1mEnter\x1b[22m to retry.";
    assert_eq!(screen_text(raw), "Paste code here Press Enter to retry.");
}

#[test]
fn reads_the_token_once_it_arrived_whole() {
    let token = "sk-ant-oat01-Ab_9-xY";
    assert_eq!(oauth_token(&format!("\x1b[2G{token}")), None);
    assert_eq!(
        oauth_token(&format!("\x1b[2G{token}\r\n")).as_deref(),
        Some(token)
    );
}

#[test]
fn reads_the_oauth_error() {
    let raw = "\x1b[38;5;211mOAuth error: That code wasn't accepted.\r\x1b[2B\x1b[39m\x1b[K\r\x1b[1C\x1b[1B\x1b[38;5;153mPress \x1b[1mEnter\x1b[22m to retry.";
    assert_eq!(
        oauth_error(raw).as_deref(),
        Some("That code wasn't accepted.")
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
