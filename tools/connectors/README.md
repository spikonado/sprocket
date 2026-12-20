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
agent search. Existing connections remain removable without the flag.

OAuth credentials alone don't grant preview access. Set `GOOGLE_WORKSPACE_PREVIEW_USERS`
on dev Convex to a comma-separated list of WorkOS user IDs. Convex checks this list at
install, sign-in, callback and credential issuance. Leave it unset in production to deny
preview access. After Google approves a product, remove `preview` from its manifest and
release the updated catalog and clients.

For [Google Workspace MCP](https://developers.google.com/workspace/guides/configure-mcp-servers),
enable the APIs and MCP services for the products you want to test in the OAuth client's project.
Create a web application client marked **Use this client for an AI-powered agent**. Register
`<CONVEX_SITE_URL>/oauth/mcp/callback` and set `GOOGLE_WORKSPACE_CLIENT_ID` and
`GOOGLE_WORKSPACE_CLIENT_SECRET` on the dev Convex deployment. Use designated test accounts.

The preview uses `/mcp/v1` with [interactive approvals](https://developers.google.com/workspace/guides/mcp-elicitation).
In Google Auth Platform → Data Access, add these scopes (prefix each with `https://www.googleapis.com/auth/`):

- [Gmail](https://developers.google.com/workspace/gmail/api/reference/mcp): `gmail.modify` covers forwarding and other mail operations. `gmail.settings.filters` adds filter creation.
- [Calendar](https://developers.google.com/workspace/calendar/api/v3/reference/mcp): `calendar.calendarlist.readonly` lists calendars. `calendar.events` covers event reads, writes, and availability.
- [Contacts (People API)](https://developers.google.com/people/api/mcp): `contacts.readonly` searches contacts, `userinfo.profile` reads the user's profile, and `directory.readonly` searches a Workspace directory (not available to personal accounts). People uses `people.googleapis.com/mcp/v1` without approval forms.
- [Chat](https://developers.google.com/workspace/chat/api/guides/configure-mcp-server): `chat.spaces` covers conversation search and creation including `historyOn`. `chat.memberships` covers member filters and membership changes. `chat.messages.readonly`, `chat.messages.create`, and `chat.messages.reactions.create` allow reading, sending, and reacting without editing or deleting messages. `chat.users.readstate` and `chat.users.spacesettings` cover read status and notifications.
- [Tasks](https://developers.google.com/workspace/tasks/reference/mcp): `tasks` covers reads and changes to tasks and task lists.
- [Drive](https://developers.google.com/workspace/drive/api/reference/mcp): `drive` covers search, shared-drive discovery, and changes to existing files within the user's permissions.
- [Docs](https://developers.google.com/workspace/docs/api/reference/mcp): `documents` reads and updates documents.
- [Sheets](https://developers.google.com/workspace/sheets/api/reference/mcp): `spreadsheets` reads and updates spreadsheets, including formulas and formatting.
- [Slides](https://developers.google.com/workspace/slides/api/reference/mcp): `presentations` reads presentations, pages, and thumbnails and updates presentations.

Each editor requests only its own scope so it can edit existing files by ID without a file picker.
Drive requests a [restricted scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
If you connected with `drive.file`, reconnect Drive to grant full access.

If you connected the read-only `/mcp/v1self` preview, go to Settings → Integrations.
Uninstall Gmail and Google Calendar, then install each again and grant both permissions
for each service. Refreshing the old tokens cannot change the saved URLs or add permissions.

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
