# Integration catalog

Each reviewed integration lives in `integrations/<id>/integration.json`, which holds its name,
description, optional icon, and components. Its kebab-case `id` matches the directory name. A remote
MCP component has an HTTPS Streamable HTTP `url`, and its server ID is the integration's ID. Manifest
IDs are bare. Existing CLI integrations use `built-in:<id>`, and managed local MCP integrations use
`built-in:local:<id>`. Users' remote MCP servers use `custom:<id>`, and their machine-local MCP
servers use `custom:local:<id>`. IDs are stored with users' servers, so don't rename shipped ones.

Import the manifest in `integrations/catalog.ts` and add it to `integrationCatalog` in ID order.
The web app and `suggest-connectors.ts` read that catalog, and the workspace build embeds the
manifests for the host.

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
example `smithery` for `ai.smithery`. It lists GitHub and Vercel because their integrations use CLIs.

Run `bun tools/connectors/suggest-connectors.ts` from the repository root after `bun install`, and
the tests with `node --test tools/connectors/*.test.ts`. The weekly workflow opens a PR with the
suggestions in its body.
