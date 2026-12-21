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
The web app reads that catalog, and the workspace build embeds the manifests for the host.

An integration's skills live in `integrations/<id>/skills/<name>/SKILL.md`, each with a `skill`
component in the manifest. The agent sees them only while the integration is ready. Skills that
need no integration live in `crates/sprocket-workspace/skills`. Integrations that download their
own software keep their pinned release and `update-release.mjs` next to the manifest, and the
weekly integrations workflow runs them.

Run the tests with `node --test integrations/*.test.ts` from the repository root.
