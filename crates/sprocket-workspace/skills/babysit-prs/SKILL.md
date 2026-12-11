---
name: babysit-prs
description: Watch PRs until their CI passes, their review threads are resolved, and the AI review bots approve them.
disable-model-invocation: true
---

Repeat these steps for the PRs the user names, or the ones you opened, until every CI failure the PR caused is fixed, every review thread is resolved, and every AI review bot has approved the PR.

1. Poll the PRs with `poll_pr`.
2. When a PR conflicts with or falls behind its base branch, update it from the base branch.
3. Fix the CI failures the PR caused.
4. Implement the review findings that are correct and relevant. For each finding you skip, reply in its thread with your reasoning.
5. Commit and push.
6. When an AI review bot doesn't re-review after your push, comment `@<bot-name> review` to ask it.
   Resolve the threads you addressed that the bot left open.
