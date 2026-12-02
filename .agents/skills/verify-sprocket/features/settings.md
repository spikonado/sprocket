# Settings

Settings replaces the inbox sidebar with a page list and shows one page in the main area. General preference switches persist in the user's account. Account is profile, usage, and Sign Out. AI Usage charts the account's recorded model calls. Integration enablement applies across the account; software and native logins are local to each computer. Settings has no URL, so a reload returns to the inbox.

## Sub-features

- `settings-open` opens settings and leaves with Back.
- `settings-nav` moves between the pages in `navigation "Settings"`.
- `settings-ai-usage` switches the AI Usage range and metric.
- `settings-pref` flips a preference switch that persists across a reload.
- `settings-github` signs in to GitHub without an install step and changes its account-wide enablement without changing its login.
- `settings-mcp` adds a custom MCP server, verifies synced status, and opens OAuth sign-in.
- `settings-catalog` browses integrations and connects one from Settings or an agent request.
- `settings-byok` shows the Connect providers cards on Providers and rejects a bogus API key.

## How to get to it (user POV)

- Choose `button "Settings"` at the bottom of the inbox sidebar. It opens General.

## Driving it with agent-browser

Precondition: the new-thread screen with the inbox sidebar visible.

- **Open.** Click `button "Settings"`. `snapshot -i` shows `button "Back"`, `navigation "Settings"` with one button per page, then `heading "General"` and its preference switches.
- **Navigate.** Click each page button. The `heading` matches its name.
- **Providers.** Click `button "Providers"`. `list "Provider order"` shows `uiPreferences.providerOrder` as stored, one `switch` per provider. Every row except Spikonado and Muse has `button "Remove <provider>"`, which swaps to `button "Remove"` and `button "Cancel"`. Confirming deletes that provider's credential, so only confirm on a provider without one, or one you added for the run.
- **Integrations.** Click `button "Integrations"`. The list has `region "Installed integrations"`, `region "Add an integration"`, and `searchbox "Search integrations"`. Open GitHub, Vercel, or KiCad from either list. The detail panel shows its description and account switch labelled `Enable <integration name>`. Use `button "Integrations"` or `button "Back to integrations"` to return to the lists. Lists and detail panels never show integration URLs. Only setup inputs take them.
- **Local software.** When install/uninstall is in scope, inspect the integration's `Install` or `Uninstall` action and record its state, account setting, and login. If it is already installed, do the `Uninstall` step first. Click `Install` and expect `Installing…`, then the integration-specific sign-in controls or ready experience; on failure, record the alert. Vercel sign-in controls appear only after installation. GitHub has no `Install` or `Uninstall` action, since Sprocket installs the GitHub CLI at startup. Click `Uninstall` and confirm the install action returns to `Install` while the account setting stays unchanged. After reinstalling, confirm the native login is preserved. Restore the original installed state. Updates use the main app's `Update available` button for detected Sprocket and integration updates.
- **MCP.** Click `button "Custom MCP server"`, select `button "URL"`, enter a unique verification name and `https://mcp.linear.app/mcp` in the setup form, then click `button "Install"`. Wait for the Linear connection entry and open it. The endpoint URL remains hidden after setup. Click `button "Install"` and stop at Linear's sign-in or consent page. The OAuth URL's `client_id` should point to the dev site's `/oauth/mcp/client-metadata.json`; open that URL and check its `client_id` and `redirect_uris` use the same site. Uninstall only the verification connection and confirm it stays gone after reload.
- **MCP tools.** Before sending any agent prompt, add `https://mcp.deepwiki.com/mcp` with a unique verification name. In its Tools section, wait for `read_wiki_structure`. Change its policy and confirm the host's `/api/connectors/mcp/<connector ID>/tools?userId=<user ID>` reports it. Uninstall this connection too. Settings must register the machine process before requesting remote credentials, even when no agent has run.
- **Convex.** Convex appears under Installed integrations without a separate install action. Open it and wait for the Tools section to list `status`, `runOneoffQuery`, and `insights`. Confirm its enable switch is present and that reloading keeps Convex listed. Tool discovery must work without selecting or changing a deployment. Leave production permissions and the user's Convex credentials unchanged.
- **Catalog.** With Linear absent from Installed integrations, search for it in Add an integration using `searchbox "Search integrations"` and open its tile. If Linear is already added, report this path as blocked and leave that connection unchanged. Click `button "Install"` once and stop at the provider's sign-in or consent page. Reload, reopen Integrations, and confirm the connection remains listed with an `Install` action when sign-in is needed. Uninstall only the connection this run added. In the scratch project, ask an agent to run `search_integrations` for Linear, report its `not_connected` hit, then run `request_integration` with `integration: "linear"`. Confirm the Linear setup card appears above the composer. Decline the request and delete the verification thread.
- **Connect providers.** On Providers, below the order list under `heading "Connect providers"`. Subscription cards come first, then one `region` per API-key provider reading `Connected` or `Not configured`, with `button "Connect API key"` disabled until its `textbox "API key"` has text. In the `OpenRouter` region, type `sk-or-bogus` and click `button "Connect API key"`. The region shows the alert `OpenRouter rejected this API key.` and stays `Not configured`. The `Google Vertex AI` region has `textbox "Service account key"` and `button "Connect service account key"` instead. Pasting text that isn't a service account's JSON key shows the alert `Paste the JSON key of a Google Cloud service account.`
- **Muse.** The `Muse Code Subscription` card shows the state of this machine's `muse` CLI, which is one of these: missing or outdated, signed out, on a plan without Muse Wonder Full, or `Connected as <account>`. Signed in, Providers also lists `Muse Code Subscription`. Install changes this machine and sign-out needs `muse logout` in a terminal, so leave both alone.
- **AI Usage.** Send a prompt first, as in [threads.md](./threads.md). On AI Usage, `30 days` and `Tokens` are selected. Click `button "24 hours"`. The chart's x-axis shows local hours ending at `Now`, the newest bar holds the prompt's tokens, and the `Tokens` stat equals `Uncached input` plus `Cache write` plus `Output` under `TOKEN TYPES`. Hovering a bar shows a tooltip with each model in that hour; `Total` appears only when the bar has more than one model. Click `button "API cost"`; `TOKEN TYPES` becomes `API COST BY TOKEN TYPE` with dollar amounts, and the `API cost` stat equals their sum without `Reasoning`, which `Output` already prices. The stat and amounts read `—` when the catalog can't price the recorded calls: missing `directApiPricing`, or cache writes without a price for their duration. In the `MODELS` table, click a model's button. Its `aria-pressed` flips, the row dims, and the stats and chart leave it out.
- **Preference.** Click `switch "Continue agents automatically after restarts and crashes"`. Its `checked` flips. Run `agent-browser reload`, wait for `New thread`, reopen Settings, and the switch keeps the new state. Click it again to restore it.
- **GitHub.** On Integrations, GitHub is under Installed integrations with no `Install` action. Open it: the panel shows the `Accounts` host rows, or an alert for a failed CLI install. GitHub and Vercel have no CLI version or `Check again` footer. Record the checked state of `switch "Enable GitHub"` and any signed-in hosts. Flip the switch, then wait for saving to finish. Reload, reopen GitHub, and confirm the account setting persists while the login stays unchanged. Restore the original account setting. Leave per-host `Use <hostname>` switches and `Sign out` unchanged.
- **Back.** Click `button "Back"`. The new-thread screen or selected thread workspace returns, along with `button "New thread"`.

- **Catalog logos.** On Integrations, scroll through Add an integration in light and dark mode. Every catalog integration should show its brand image, not the generic plug, with no added white background. Open an integration and check its panel logo too. Restore the original theme.

## Gotchas

- Preferences belong to the user's dev account. Flip one at a time and restore it. `Settle threads when their PRs merge` can settle the user's real dev threads while on.
- `Sign Out` on Account signs the shared browser out, and signing back in needs a new device code.
- Connecting a provider on Providers needs a real ChatGPT, Claude or Muse login or a real API key, signing in to GitHub or Vercel needs the user to approve a device code, and saving a card on Payments needs an Agentcard passkey. Report those flows as unreachable.
- Integration install/uninstall changes packages on this machine. Run the local software journey only when those changes are in scope; otherwise report it as skipped. Account enablement affects all the user's computers. Stop OAuth checks at sign-in or consent; continuing needs the user's approval.
- Integration settings have no Update button. Use only the main app's `Update available` button for updates.
- `snapshot -i` doesn't mark the current page button. Use the heading.
