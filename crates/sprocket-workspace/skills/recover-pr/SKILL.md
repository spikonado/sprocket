---
name: recover-pr
description: Bring an outdated pull request up to date.
disable-model-invocation: true
---

1. Rebase the PR the user names onto the latest default branch and resolve its conflicts.
2. Run `/cleanup` on the PR, then push it.
3. Run `/babysit-prs` on the PR.
4. Explain the PR's implementation to the user.
