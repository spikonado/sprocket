# Backwards Compatibility

Clients older than v0.5.0 are unsupported. Each shim below is temporary code with a removal gate. Remove an entry in the PR that removes its shim. Historical formats that stay forever are listed once at the end.

## Convex API shims

### Retired attachment storage quota

The `tiers.storageBytes` field and `storageUsage` table stay in the schema so `migrations:dropTierStorageBytes` and `migrations:clearStorageUsage` can remove their data. Remove both, and the two migrations, once they finish on production.

A usesprocket.dev build from before the quota was removed crashes its pricing page without `storageBytes`, so `pricing:getPublicCatalog` returns it as `null`. Remove it once the site is deployed without it.

### Gateway URL in run and title grants

`agentRuntime:createRun` and the `threadTitles` request functions return `gatewayUrl`, which released clients send model requests to. Current clients use their built-in `PUBLIC_MODEL_GATEWAY_URL`. Remove the field once the minimum supported release does.

### Gateway quota checks and debits

Keep the app-token endpoints `gateway:checkQuota` and `gateway:consumeQuota` until every deployed gateway and rollback target uses the signed `gateway:authorize` and `gateway:charge` calls.

### Service tiers

Clients released through v0.5.3 send `fastMode` for runs and `fast` for subagents, and read those booleans from run context, handoffs, and thread settings. The API accepts them and derives them from `serviceTier` in responses. Remove those API shims once the minimum supported release uses `serviceTier`. Remove stored `fastMode` fields and their read fallback after that gate passes and both service tier backfills finish.

Once tier-aware writes begin, rolling back to the previous backend requires a coordinated conversion of run and thread settings and usage records, including usage totals, or a tier-aware rollback target. Stopping the backfills alone is insufficient. Ultrafast cannot be represented faithfully by the old boolean or usage schema. Older hosts also cannot decode tier-aware `run-recovery.json` entries and may fail to start; recover or safely preserve pending entries before downgrading a host.

### Transcript part format

Released v0.5.x agents send completion `work`, separate `toolInvocations`, and section metadata on `beginToolJob`. Keep accepting those arguments. Current agents put `toolInvocationId` on each completion call item and send no section data. Completion `sections` are ignored, as described in "Retired transcript section summaries".

Released agents expect a boolean from `beginRun`, `saveContextHandoff`, `executor:complete` and `executor:fail`, and a completion document or `null` from `finalizeCompletionCall`. Callers get the created parts only with `returnParts: true`. Once agents that don't send it age out, return parts unconditionally and remove the old response shapes.

Released agents also read `parts` from `finalizeCompletionCall`. Current agents read only `completion`. Once released agents that read `parts` age out, stop returning it.

Released clients download parts through `transcript:getPartsPage`. Their replicas need `work` for grouping, `started` tool parts for running tools, and copied `callId`, `name` and command input on tool parts. Convex keeps writing all of these, deriving `work` and job sections for current agents in `lib/legacyTranscriptWork.ts`. Current readers ignore them: they derive blocks from item order, pair results by `toolInvocationId`, and skip `started` parts.

Once clients through v0.5.x age out, stop writing these fields, migrate `work` and old `completion.streamId` off stored parts, and drop copied tool fields where a matching call item has them. Keep every part number, including `started` parts.

### Transcript bodies in R2

Current agents upload large completion `{ items }` and tool `{ output }` bodies to R2 and store only `blob: { sha256, size }` on the part. Released clients read parts inline, so `transcript:getPartsPage`, `getPartsPageForRun` and `subagents:transcriptPartsPage` throw "Update Sprocket to open this thread." when a page has a blob part, unless the caller sends `blobs: true`. Agents still send the items to `finalizeCompletionCall` and the result to `executor:complete` inline, because Convex validates tool assignments and settles jobs from them. Once clients that omit `blobs` age out, make blob reads the only path, remove `subagents:transcriptPartsPage`, and migrate inline history bodies to R2.

### Retired conversation content sharing

Released UIs unmask session replays unless `uiPreferences.getMine` reports `shareConversationContent: false`, so it always does, returning only that field for users with no saved preferences. They also call `uiPreferences.setShareConversationContent`, which accepts and ignores the value. Released agents default the missing `shareConversationContent` in `agentRuntime.getContext` to `false` and send no content. Once those UIs age out, remove the mutation and the `getMine` override.

### Retired cloud request mutations

Released agents start cloud scrapes with `webRequests:start` or `firecrawlRequests:start` and hosted parses with `hostedParse:createUpload`. Current agents call the `/agent/scrape` and `/agent/parse` HTTP actions instead. The three mutations accept any arguments and throw "Update Sprocket to scrape pages and parse documents in the cloud.", so released agents never reach the rest of the old flows. Remove `hostedParse.ts`, `webRequests.ts`, `firecrawlRequests.ts` and `retiredCloudRequest` once clients that call them age out.

### Retired command sync

Released hosts call `commands:get` to decide whether to upload each local command session, and to read sessions they can't find on disk. `get` returns a finished, failed command with no output, so hosts mark every session synced, report missing sessions as failed, and never call the removed `sync` or `getLogChunks`. Remove `commands.ts` once hosts that call `commands:get` age out.

### Artifact source path and registry

Agents released through v0.5.3 send `sourcePath` to `artifacts:addArtifact` and `artifacts:editArtifact`, which accept and ignore it. Remove the argument once those agents age out.

Released hosts subscribe to `artifacts:getArtifactState` and require increasing revisions, including on deletion. Released hosts and agents also compare the registry revision across `listArtifacts` and `listArtifactsForRun` pages. Keep `artifactRegistries` and its transactional updates until those clients age out. Current UI queries read metadata directly. Once registry clients age out, remove `getArtifactState`, the registry page revisions and registry writes, run `migrations:clearArtifactRegistries` on production, then remove the empty table, helper and cleanup migration. Do not run that cleanup while released registry subscribers are supported.

### Ignored prompt deferral flag

Agents released through v0.6.0 send `deferPrompt: true` to `agentRuntime.createGatewayRun` and `subagents:createOrSend`. Every run now records its prompt in `beginRun`, so both accept and ignore the argument. Remove it once those agents age out.

### Run context prompt

Released agents require `prompt` from `agentRuntime.getContext`. Current agents read the prompt they submitted from memory and the pending prompt or transcript otherwise. Once agents that read `prompt` age out, remove it from `getContext`.

### Usage-limit failure kind

Released v0.5.x agents send `failureKind: 'usage_limit'` to `agentRuntime.finalizeExecutorRun` when `issueGatewayCredential` throws the `USAGE_LIMIT_REACHED` code, and prefer that failure when every provider fails. The mutation accepts and ignores the argument. Once those agents age out, remove the argument.

### Retired Convex thread title regeneration

Released UIs regenerate thread titles with the `threadTitles.regenerate` action. Titles are now generated on the user's machine through `/api/threads/title/regenerate`, so the action throws "Update Sprocket to regenerate thread titles." Remove it once UIs that call it age out.

### Convex-built title conversations

Released v0.6.1 to v0.6.3 hosts read the conversation for a title regeneration from the `threadTitles.conversation` action, which reads the transcript and its R2 blobs. Current hosts read it from their transcript store and download only missing parts. Remove `conversation`, `readTranscript`, their helpers and test, and the regeneration source's `throughNumber` once those hosts age out.

### Retired transcript section summaries

Released agents send `sections` to `agentRuntime.finalizeCompletionCall`. The mutation accepts and ignores it. Remove the argument and `sectionOrder` once agents that send it age out. Transcript parts still keep `work`, and tool jobs still accept their section assignments, because supported clients use those fields to display history.

### Saved GitHub tokens

Released UIs call `githubCredentials:saveToken` and `removeToken`, and released hosts call `issueTokens` to read the tokens saved in WorkOS Vault. Current clients sign in through the GitHub CLI or read environment tokens and never call the module. Once those clients age out, delete `githubCredentials.ts` and the saved `sprocket-github-*` WorkOS Vault objects.

### Subagent listing and transcript pages

Released agents start `list_subagents` jobs and call `subagents:listChildren` for them, and read subagent transcripts through `subagents:transcriptPartsPage`. Current agents use `list_threads` with `threads:listForRun`, and `transcript:getPartsPageForRun` with `threadId`. Once those agents age out, delete both mutations and move `list_subagents` from `vCurrentExecutorJobKind` to the retired kinds in `vExecutorJobKind`. Stored `list_subagents` jobs stay readable, see the permanent list.

### Per-kind poll tools

Released agents start `poll_cmd`, `poll_subagent`, `poll_pr`, `poll_question` and `poll_checkout` jobs. Current agents start one `poll` job with a list per kind. Once those agents age out, move the five kinds from `vCurrentExecutorJobKind` to the retired kinds in `vExecutorJobKind`, along with their payloads and results. Stored jobs stay readable, see the permanent list.

### Tool image URLs

Released agents send `parse_file` and `scrape_url` images to models as Convex storage URLs. They look each image up with `imageUploads:toolImageUrlsForRun` and upload missing ones through `registerToolImageForRun`, and v0.5.x agents fail the image when either call fails. Current agents send images inline or by Sprocket gateway file ID and call neither. `migrations:deleteToolImages` deletes the tool-image rows, which are the ones with `sha256`, and their files, skipping threads with an active run because released agents reuse an image's URL until their run ends. The Convex Production workflow runs it after each deploy, and released agents upload an image again on their next turn. Once those agents age out, delete both mutations, the `by_threadId_and_sha256_and_storageDeletedAt` index, the `sha256` field and the migration, after deleting the tool-image rows added since. Remove the "Convex storage image URLs" shim in spikonado/ai-gateway's `BACKWARDS_COMPATIBILITY.md` at the same time.

Older Sprocket gateways have no `/api/v1/files`. The desktop client stops trying uploads for that model instance after a 404, 405 or 501 and sends inline images. Remove this unsupported-route check once every supported gateway and rollback target serves the files endpoint. Keep inline fallback for cache outages.

### Convex storage attachments

Released v0.5.x clients attach files through Convex storage. `imageUploads:generateUploadUrl` throws "Update Sprocket to attach files.", and `agentRuntime.createGatewayRun` still accepts `storageIds` but rejects a non-empty list. `transcript:attachmentUrlForRun` and `attachmentDownloadByStorageId` take any string and return `null`, so those clients show every attachment as unavailable. Their `TranscriptAttachmentMeta` requires `storageId`, so file attachments repeat `fileId` there. Once those clients age out, remove `generateUploadUrl`, the `storageIds` argument and both queries, make `fileIds` required, stop writing the repeated `storageId`, and migrate it off `threadTranscriptParts` and `runs.pendingPrompt`.

## Convex data shims

### Stored conversation sharing preferences

Older `uiPreferences` rows carry `shareConversationContent`, so the schema keeps it optional. `migrations:dropShareConversationContent` unsets it, and the Convex Production workflow runs it after each deploy. Once `bunx convex run --component migrations lib:getStatus` reports it done on production and the "Retired conversation content sharing" shim is gone, drop the field and the migration.

### Stored subagent provider restrictions

Older `uiPreferences` rows carry `restrictSubagentsToProvider`, so the schema keeps it optional. `migrations:dropRestrictSubagentsToProvider` unsets it, and the Convex Production workflow runs it after each deploy. Once `bunx convex run --component migrations lib:getStatus` reports it done on production, drop the field and the migration.

### Migration records

`migrationSchedules` and the `migrations` component's data keep completion records for finished backfills. Remove the table and that data after an operator deletes or archives those records on each deployment.

### Machine-wide artifact bindings

Older data directories keep workspace-specific `artifact-bindings/<identity-hash>/bindings.json` files. The machine-wide registry imports the current workspace and paths in `project-attachments.json` under both registry locks, makes paths absolute, and removes each imported registry only after persisting the replacement. Duplicate artifact bindings keep the existing machine-wide path and leave all files untouched. Keep this importer until supported data directories no longer contain workspace-specific registries; legacy entries without a synced revision use their content hash as the initial baseline.

### Root thread inbox state

Deploy the `inbox` indexes and listing switch only after `bunx convex run --prod --component migrations lib:getStatus` reports `migrations:backfillInbox` complete. Indexed listings cannot see roots without `inbox`.

Released clients read `archivedAt` and pass `state` instead of `section` to `inbox:list`. Keep `archivedAt` in sync and include working and snoozed threads in their unsettled list. Snoozed threads sort first in that list.

Once those clients age out, drop the `state` argument, stop writing `archivedAt` and run a migration to unset it. When that migration finishes, remove the field, the `storedInbox` fallback and both migrations.

### Retired credit packs

`creditPacks` is an untyped table kept only so the schema accepts its old rows. `migrations:clearCreditPacks` deletes them, and the Convex Production workflow runs it after each deploy. Once `bunx convex run --prod --component migrations lib:getStatus` reports it done, remove the table and the migration.

### Dodo webhook ledger

`dodoWebhookEvents` keeps the retired webhook ledger so an operator can find customers it may have double-charged with `bunx convex run --prod billingAudit:listDoubleCharges`. Before running it, rerun by hand any `dodo:syncCustomer` run from the subscription resync that failed in the dashboard logs. After those refunds, run `bunx convex run --prod billingAudit:deleteWebhookEvents` on each deployment, then remove the table, `billingAudit.ts`, and the `billingAudit` assertions in `subscriptions.test.ts`.

### Unprefixed MCP server IDs

Older `mcpServers` rows carry an unprefixed `integrationId` slug, a `name` for built-in servers and a `catalogId`, so the schema keeps `catalogId` optional. `migrations:prefixMcpServerIds` rewrites each row, its `mcpToolPolicies` and its `remote:<slug>` preference to `built-in:<catalogId>`. It uses `custom:<slug>` instead when the row has no `catalogId`, an older row shares it, or `built-in:<catalogId>` is taken, and adds a `-<n>` suffix if that is taken too. It unsets `catalogId` and the built-in `name`, and schedules `mcpServers:moveCredentials` to move its WorkOS Vault objects to the new ID. After it, `migrations:prefixIntegrationPreferences` deletes `remote:` preferences left without a server and rewrites bare IDs to `built-in:<id>` for catalog entries and `local:<id>` otherwise. The Convex Production workflow runs both after each deploy. Once `bunx convex run --component migrations lib:getStatus` reports them done on production and the deployment's scheduled functions show no pending or failed `mcpServers:moveCredentials` runs, drop `catalogId`, `moveCredentials` and both migrations.

### Stored executor job and result fields

Each of these Convex variants goes once a full production scan confirms no retained row uses it:

- `truncated` on `read_skill` results. Also wait for released clients that send it to age out.
- `hidden` on executor jobs. Sectionless jobs keep their terminal-write fallback during reconciliation until they're reconciled.
- `headSha` and non-`true` `conflicting` on `poll_pr` results.
- The `pending` executor job status, from before jobs were inserted as `claimed`.
- `vStoredExecutorJobResult` accepts older `ask_question` and `poll_question` results with `pending`, `timedOut` and `skipped` instead of `status`, `answer.optionLabel`, and `question` and `options` on ask results.

## Local data directory shims

### ChatGPT account order

Local `chatgpt-siwc.json` files can contain an `active` account per user. Loading moves that account to the front of the saved order and rewrites the file without `active`. Session IDs and credentials stay unchanged. Downgrading to a release with selected accounts requires selecting an account again. Remove the legacy field decoder once supported installations have migrated their local stores. The select endpoint needs no shim because the server and UI ship together.

### Saved run requests with storage IDs

Run recovery records saved by released servers carry `storageIds`, so `AgentLaunchRequest.file_ids` accepts it as an alias. Remove the alias once releases through v0.5.x are outside the direct-upgrade window.

### Call item invocation IDs in local transcripts

Parts that released clients saved locally keep tool invocation IDs in `work.toolInvocations` instead of on their call items. `TranscriptPart` deserialization and `to_local_part` in `crates/sprocket-transcript` copy them onto the items with `normalize_legacy_tool_invocations`. Remove it once old local transcript caches are deleted and downloaded again.

### Completion item metadata

Transcripts from released clients lack `providerMetadata.rigNative` and `origin`. In `crates/sprocket-agent/src/history.rs`, `legacy_text_native_item` and `legacy_tool_call_fields` rebuild native items from their older `providerMetadata` fields, and a missing `reasoningIssuer` means `LEGACY_REASONING_ISSUER`. Released clients stored Anthropic thinking signatures as `openai.reasoningEncryptedContent`, so `legacy_anthropic_thinking` rebuilds the `thinking` block for an `anthropic.messages` origin. `assign_unidentified_legacy_history_origin` in `crates/sprocket-agent/src/types.rs` assigns the selected model's origin. Keep these fallbacks until a versioned migration rewrites all stored local JSONL and Convex transcripts.

## Repository file shims

### KiCad connector pins at the old path

Released hosts install and update the KiCad connector from `tools/kicad/{releases.json,requirements.txt,kipy-api.py,kicad-view.py}` at the last `main` commit that changed `tools/kicad/releases.json`. `integrations/kicad/update-release.mjs` copies those files from `integrations/kicad` to `tools/kicad` with every new pin, and the integrations workflow commits both. Once hosts released before the move to `integrations/kicad` age out, delete `tools/kicad` and the copy step.

## Permanent history formats

MCP OAuth clients and pending sign-ins without `customOrigin` use the original `CONVEX_SITE_URL`. Providers bind grants to exact client IDs and callback URLs. Keep the original metadata and callback endpoints available and set `MCP_OAUTH_ORIGIN` for new registrations.

Stored executor jobs, transcripts and local data files keep accepting these historical shapes so history stays readable. No lossless rewrite exists, so they have no removal gate:

- Tool parts with `status: 'started'`. Readers skip them, but retain their part numbers so transcript ranges stay contiguous.
- Historical tool results without a matching completion call, including `executor-job:<id>` call IDs. Their `name`, `callId`, and optional `input` preserve details unavailable in a call item.
- `spawn_subagent` calls with `threadId`, from before follow-ups moved to `control_subagent`.
- Retired tool names `exec_command`, `control_command`, `poll_command`, `write_stdin` and `await_question`, their historical `yieldTimeMs` values, and question text, options and poll IDs in results.
- Retired integration tool names `service_search`, `search_connectors` and `request_connector`, including search `limit`, request `connector`, and tool, CLI and not-connected search results using `connector` and `connectorId`. Search failures retain `unavailable` entries with `connector` and `error`.
- `service_describe` jobs with `paths` payloads and `tools` results, from before tool schemas moved to `service_tool_describe`. Their tool descriptions may omit `description`.
- The optional `workdir` on `vExecCommandPayload`, shown as `(cwd …)` in the UI and ignored on replay.
- Retired tool kinds: the old artifact create and update tools, Browserbase `browser_observe`, `browser_act` and `browser_extract`, Firecrawl `browser_interact` and `browser_screenshot`, `screenshot_url`, and `list_connectors`.
- Scope and thread metadata on artifact tool payloads and results.
- `add_artifact` and `edit_artifact` jobs, from before `bind_artifact` replaced them, and the `repositoryKey`, `type`, `contentType`, `title`, `revision` and `updatedAt` fields on artifact tool results.
- `parse_file` URL sources and legacy command results.
- `name` and `description` on `read_skill` results.
- Retired Prava tool kinds `mandate_setup`, `mandate_status`, `mandate_list`, `mandate_charge` and `mandate_report`, with their payloads and results, including `mandate_status` results without `description`.
- `merchant` on `card_checkout` results, and `{ recorded: true }` `report_order` results.
- `report_order` payloads without `outcome`, which all reported orders.
- `eventsPath` on command tool results, which released servers still send.
- Command tool results without `nextOffset`, which released agents still send. The next read of that session starts from the beginning of its output.
- `apply_patch` results without `source` for renames and copies.
- `createdAt` on stored `list_artifacts` results.
- `summary` on `scrape_url` results, from before `outline` replaced it, `images`, from before image references moved into the markdown, and `highlights`, from before the tool dropped `query`.
- `query` on `scrape_url` payloads, which released agents still send. Scrapes ignore it.
- `purchases` rows without `runId`, from before checkouts recorded their run. They never count as waiting for input.
- `numResults` on `web_search` payloads, which released agents still send. Search ignores it.
- Single-target `poll_cmd` (`sessionId`), `poll_subagent` (`threadId`, `cursor`) and `poll_pr` (`repository`, `number`, `cursor`) payloads and their single-object results, from before each poll took a list of targets. Released agents still send them.
- The retired `poll_cmd`, `poll_subagent`, `poll_pr`, `poll_question` and `poll_checkout` tool kinds, with their payloads, results and transcript display, from before `poll` replaced them.
- The retired `list_subagent_models` tool kind, including `defaultModelId`, `defaultFast`, and model `label`, `vendor` and `supportsImages` on its results.
- `lastError: null`, empty `pendingQuestions`, `settings.fast` and `settings.completionProvider` on subagent tool results, and `hasMore` on `list_subagents` results. Historical subagent tool inputs and job results can use `fast` without `serviceTier`.
- The retired `list_subagents` tool kind, with its payloads and results.
- Completion items without `startedAt`, `completedAt` or `streamId`, and local parts without `createdAt`.
- `completionProvider: 'chatgpt'` on threads and runs. Local SIWC runs use the same ID, so `chatgpt` stays in `completionProviderIds`.
- Historical runs without `lastCompletionProvider`. Handoffs use the run's `completionProvider`, defaulting to `spikonado`, because the committed provider cannot be recovered reliably.
- Saved multi-provider errors with the `Spikonado:` prefix. The UI displays these entries as Sprocket.
- Settled-tool output and section assignments of jobs without section metadata, which reconciliation preserves.
- Local readers of `scrape_url` and `read_skill` `truncated`, `jobId` pairing and command parts without input.
- `project-attachments.json` records without `lastMessageSentAt`, which load as 0 so those projects sort by `lastUsedAt`.
- `run-recovery.json` launch requests with `fastMode`, decoded as service tier `fast` or `standard`.
- Tool-output images cached before they were fitted for models, which `replay_image_output` fits on replay.
- Prompt attachments with only a Convex `storageId`, and sometimes a `url`, from before attachments moved to R2. Convex and local transcript caches keep them, and the UI and agent treat them as deleted files.
