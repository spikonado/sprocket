---
name: managing-tailscale
description: Manage a tailnet, troubleshoot Tailscale connections, or configure Tailscale SSH, Serve, and Funnel.
---

# Manage Tailscale

## Choose the interface

- For local connections, SSH, Serve, and Funnel, check `tailscale <command> --help`. Ask before [installing Tailscale](https://tailscale.com/download) or joining a tailnet.
- For tailnet administration, check the [API reference](https://tailscale.com/api) for endpoints and required scopes. If the public API lacks the operation, use the signed-in browser instead of private dashboard endpoints.

## Authenticate API requests

Sprocket does not provision or store Tailscale API credentials. CLI sign-in does not grant API access. Prefer an existing [trust credential](https://tailscale.com/docs/reference/trust-credentials) scoped to the task. Have the HTTP client read secrets from the user's secret manager or environment. Keep secrets out of command arguments and transcripts. Write new keys directly to the user's chosen secret store.

## Apply and verify changes

1. Confirm the target tailnet and inspect the current state. Ask before changes that could disconnect devices, remove users, revoke credentials, or broaden access.
2. For policy edits, preserve unrelated rules and validate the proposed policy through the API. Use the API's conditional write to avoid overwriting concurrent edits.
3. Read back the resulting state and verify the requested change before reporting success.
