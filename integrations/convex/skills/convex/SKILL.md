---
name: convex
description: Use when building or changing a Convex backend, deploying it, importing or exporting data, or inspecting Convex data, logs, and health.
---

# Convex

## Select the project and deployment

Find the app directory containing `package.json` and `convex.json`, including any configured functions directory. Inspect its scripts, installed Convex version, schema, and generated API before changing code. Run CLI commands from that app directory using the app's package manager and scripts when they select env files or run extra checks; otherwise run `bunx --bun convex`.

For an existing app, install its locked dependencies first so CLI commands use the app's Convex version. For a new app, add `convex` with the project's package manager.

Target development deployments by default, and keep deployment selectors explicit when switching environments. Announce the target project, deployment name, and deployment type before any command that changes code, data, or environment variables. Get explicit user approval for production changes, destructive imports, and restores. The CLI runs with the user's full credentials, and MCP production protections do not restrict shell commands.

If authentication is missing, ask the user to run `bunx --bun convex login`. For restricted access, a deployment-scoped `CONVEX_DEPLOY_KEY` scopes CLI access to one deployment. Keep keys and environment variable values out of committed files, logs, and reports.

## Choose the tool

| Task                                                                                                               | Tool |
| ------------------------------------------------------------------------------------------------------------------ | ---- |
| Develop and push functions, generate types, deploy, import/export snapshots                                        | CLI  |
| Inspect schemas, deployed function specs, data, structured logs, and health insights; run read-only ad hoc queries | MCP  |

### CLI

Check `bunx --bun convex --help` and `<subcommand> --help` for the installed version before passing unfamiliar flags.

- `dev --once` pushes to the selected development deployment. Treat it as a write rather than a read-only check.
- `deploy` targets production by default.

### MCP

Discover tools on `built-in:local:convex` through `service_describe` and `service_tool_describe`. Call `status` with the absolute app directory as `projectDir`, then pass the returned deployment selector to subsequent calls. The MCP process is shared across projects, so its working directory does not select a deployment.

- Use `runOneoffQuery` for read-only investigation instead of deploying a temporary helper function. Bound data and log requests with pagination.
- `insights` is unavailable with a deployment-scoped deploy key.
- `run` can execute mutations and actions. Verify the function type and arguments before calling it.
- With environment tools, list variable names unless values are required for the task.
- Keep the default production protections, which allow metadata and health reads while blocking production data, secrets, and writes. If a task needs broader production access, ask the user to approve a separately configured server with the minimum required permissions.

## Implement and verify

Check any project Convex guidelines first, then fetch current docs from [Convex docs](https://docs.convex.dev/llms.txt). Pages accept a `.md` suffix, such as [functions](https://docs.convex.dev/functions.md), [schemas](https://docs.convex.dev/database/schemas.md), and [auth](https://docs.convex.dev/auth.md). Verify against installed types when docs differ from the app's version.

- Reuse existing functions and indexes. Validate public function arguments and enforce identity and document ownership on the server.
- Keep database reads in queries and atomic writes in mutations. Put external I/O in actions. Use indexed, bounded reads and pagination as data grows.
- Let Convex queries drive reactive UI state instead of adding a second polling or cache layer.
- Edit source schemas and functions, then regenerate types through the app's scripts instead of editing generated files.

Run the app's type checks and relevant tests, using existing `convex-test` coverage for auth, migrations, and data integrity. After an approved development push, verify the affected behavior and inspect bounded logs or insights. Report the selected deployment, checks run, and any access that remains blocked.
