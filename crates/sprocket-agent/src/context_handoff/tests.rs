use super::*;

#[test]
fn handoff_is_due_once_reported_context_reaches_the_limit() {
    assert!(!ContextHandoffHook::new(100, 99).handoff_due());
    assert!(ContextHandoffHook::new(100, 100).handoff_due());
    assert!(!ContextHandoffHook::new(100, 0).handoff_due());
}
