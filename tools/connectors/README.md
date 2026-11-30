# Connectors

Each reviewed integration lives in `integrations/<id>/integration.json`. The manifest owns its
name, description, optional icon, and components. Remote MCP components use HTTPS Streamable HTTP
URLs and have their own kebab-case `id`. Keep the kebab-case integration `id` equal to its
directory name. Manifest IDs are bare; Sprocket refers to them as `built-in:<id>`, next to users'
`custom:<id>` and machine `local:<id>` integrations. IDs are stored with users' servers, so keep
shipped IDs stable.

Import the manifest in `integrations/catalog.ts` and add it to `integrationCatalog` in ID order.
The web app and MCP suggestion tooling use that catalog. The workspace build embeds the same
manifests for the host.

Package skills live in `integrations/<id>/skills/<name>/SKILL.md` and have a skill component in the
manifest. Their integration requirement comes from package ownership, so their frontmatter needs
no extra field. Standalone skills remain in `crates/sprocket-workspace/skills` and don't require
an integration. Integrations that download their own software keep their pinned release and
`update-release.mjs` next to the manifest. The weekly integrations workflow
runs them.

MCP registries only suggest additions. `suggest-connectors.ts` reads the
[official MCP Registry](https://registry.modelcontextprotocol.io) and writes up to ten servers to
`candidates.json`, one per registrable domain, in registry name order. A suggestion must be active
and latest, and have an HTTPS Streamable HTTP remote without URL templates on the domain its
registry namespace proves. Domain checks use the Public Suffix List, including private suffixes.
Domains already in remote MCP package components are skipped.

`excluded.json` rejects suggestion ids, which are the first label of the registrable domain, for
example `smithery` for `ai.smithery`. It lists GitHub and Vercel because they have CLI connectors.

Run `bun tools/connectors/suggest-connectors.ts` from the repository root after `bun install`, and
the tests with `node --test tools/connectors/*.test.ts`. The weekly workflow opens a PR with the
suggestions in its body.
