---
name: babysit-prs
description: Watch PRs until their CI passes, their review threads are resolved, and the AI review bots approve them.
disable-model-invocation: true
---

Repeat these steps for the PRs the user names, or the ones you opened, until CI has finished with no failures the PR caused, every review thread is resolved, and every AI review bot has approved the PR's latest commit.

1. Poll the PRs with `poll_pr`. It skips comments that existed before your first poll, lists only some of the new ones when many arrive, and doesn't report whether threads are resolved. So on the first poll, whenever it lists fewer comments than arrived, and before you stop, read the PR's reviews and unresolved threads with `gh`.
2. When a PR conflicts with or falls behind its base branch, update it from the base branch.
3. Fix the CI failures the PR caused. Rerun the failed jobs the PR didn't cause.
4. Implement the review findings that are correct and relevant. For each finding you skip, reply in its thread with your reasoning.
5. Commit and push.
6. When an AI review bot doesn't re-review after your push, comment `@<bot-name> review` to ask it.
   Resolve the threads you addressed that the bot left open.
