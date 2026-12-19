---
name: managing-tailscale
description: Use for Tailscale tailnet administration, connectivity troubleshooting, SSH, Serve, and Funnel.
---

# Manage Tailscale

## Choose the interface

- Tailnet administration: use the public REST API at `https://api.tailscale.com/api/v2`. Fetch [the API reference](https://tailscale.com/api) for current endpoints, request bodies, and required scopes. The machine's `tailscale login` does not authenticate API requests.
- Local connections, SSH, Serve, and Funnel: check `tailscale version`, then use `tailscale <command> --help`. Ask before [installing Tailscale](https://tailscale.com/download) or joining a tailnet. Both change the host network.
- Documentation: the Tailscale MCP server searches documentation only. It cannot read or change the user's tailnet.
- Dashboard-only operations: use the signed-in browser when the public API has no equivalent. Report that limitation rather than calling private dashboard endpoints.

## Authenticate API requests

Prefer an existing [OAuth client](https://tailscale.com/docs/features/oauth-clients) or [federated identity](https://tailscale.com/docs/reference/trust-credentials). Request only the scopes needed for the task.

If neither is available, use an API access token from [Keys](https://login.tailscale.com/admin/settings/keys). It inherits the user's permissions. A device auth key cannot authenticate API requests.

Have the user provision credentials through their secret manager or the command environment, not chat or committed files. Use `TAILSCALE_API_KEY` for an API access token, or `TAILSCALE_CLIENT_ID` and `TAILSCALE_CLIENT_SECRET` for an OAuth client. These are workflow conventions, not variables read by the Tailscale CLI.

Read secrets from the environment inside the HTTP client. Keep credentials and tokens out of command arguments, output, and saved artifacts. For OAuth, exchange client credentials at `POST https://api.tailscale.com/api/v2/oauth/token`. Send bearer tokens only to `api.tailscale.com`.

## Apply and verify changes

1. Confirm the target tailnet and read the resource you plan to change. Use the explicit tailnet name unless you've verified that the credential's default (`-`) is the intended target.
2. Ask before changes that could disconnect devices, remove users, revoke credentials, or broaden network access.
3. For policy edits, preserve unrelated rules, validate the proposed policy through the API, and use the documented write precondition to avoid overwriting concurrent edits. For new auth keys, write directly to the user's chosen secret store.
4. Read back the resource and report what changed. If access is denied, identify the missing scope or role before retrying.
