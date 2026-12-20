# Integration catalog

Each reviewed integration lives in `integrations/<id>/integration.json`, which holds its name,
description, search keywords, optional icon, and components. Keep descriptions to one short line
about what the agent can do for the user. Put extra capabilities and product aliases in `keywords`.
Its kebab-case `id` matches the directory name. A remote
MCP component has an HTTPS Streamable HTTP `url`, and its server ID is the integration's ID. Manifest
IDs are bare. Built-in integrations use `built-in:<id>`, or `built-in:local:<id>` when they include
a local MCP server. Users' remote MCP servers use `custom:<id>`, and their machine-local MCP servers
use `custom:local:<id>`. IDs are stored with users' servers, so don't rename shipped ones.

Import the manifest in `integrations/catalog.ts` and add it to `integrationCatalog` in ID order.
The web app and `suggest-connectors.ts` read that catalog, and the workspace build embeds the
manifests for the host.

## Google Workspace preview

Run `VITE_INTEGRATION_PREVIEW=1 bun dev` to include preview integrations in Settings and
agent search. Existing connections remain removable without the flag. Leave the production
OAuth credentials unset until the public rollout.

For [Google Workspace MCP](https://developers.google.com/workspace/guides/configure-mcp-servers),
enable the Gmail and Calendar APIs and their MCP services in the OAuth client's project.
Create a web application client marked **Use this client for an AI-powered agent**. Register
`<CONVEX_SITE_URL>/oauth/mcp/callback` and set `GOOGLE_WORKSPACE_CLIENT_ID` and
`GOOGLE_WORKSPACE_CLIENT_SECRET` on the dev Convex deployment. Use designated test accounts.

The preview uses `/mcp/v1self`, which omits results that require interactive approval.
Google lists tools outside the granted scopes. Keep the host's `retain_scoped_tools` in sync
with the scopes in `mcpOAuth.ts`.

## Integration packages

An integration's skills live in `integrations/<id>/skills/<name>/SKILL.md`, each with a `skill`
component in the manifest. The agent sees them only while the integration is ready. Skills that
need no integration live in `crates/sprocket-workspace/skills`. Integrations that download their
own software keep their pinned release and `update-release.mjs` next to the manifest, and the
weekly integrations workflow runs them.

MCP registries only suggest additions. `suggest-connectors.ts` reads the
[official MCP Registry](https://registry.modelcontextprotocol.io) and writes up to ten servers to
`candidates.json`, one per registrable domain, in registry name order. A suggestion must be active
and latest, and have an HTTPS Streamable HTTP remote without URL templates on the domain its
registry namespace proves. Domain checks use the Public Suffix List, including private suffixes.
Domains already in remote MCP package components are skipped.

`excluded.json` rejects suggestion ids, which are the first label of the registrable domain, for
example `smithery` for `ai.smithery`. It lists Cloudflare, GitHub, and Vercel because their integrations use CLIs.

Run `bun tools/connectors/suggest-connectors.ts` from the repository root after `bun install`, and
the tests with `node --test tools/connectors/*.test.ts`. The weekly workflow opens a PR with the
suggestions in its body.
