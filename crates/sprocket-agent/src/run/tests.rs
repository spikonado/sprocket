use super::should_continue_without_prompt;

#[test]
fn prompted_continuations_use_their_user_prompt() {
    assert!(!should_continue_without_prompt(false, true, "Ship it"));
    assert!(should_continue_without_prompt(false, true, ""));
    assert!(should_continue_without_prompt(true, true, "Ship it"));
}
