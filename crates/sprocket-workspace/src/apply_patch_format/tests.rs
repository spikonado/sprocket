use super::*;

#[test]
fn rejects_unified_style_hunk_headers_in_begin_patch() {
    let error = parse_apply_patch(
        "*** Begin Patch\n\
             *** Update File: file.txt\n\
             @@ -1 +1 @@\n\
             -before\n\
             +after\n\
             *** End Patch",
    )
    .err()
    .expect("unified @@ ranges must not parse as Begin Patch anchors");

    let message = format!("{error:#}");
    assert!(
        message.contains("'@@ -1 +1 @@': use '@@' or '@@ anchor text'"),
        "unexpected error: {message}"
    );
}
