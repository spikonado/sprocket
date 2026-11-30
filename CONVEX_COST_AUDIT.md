# Convex storage and I/O cost audit

## Recommendation

Keep Convex for authentication, billing, run ownership, durable coordination, and small reactive records. Its transactional guarantees matter for billing and run claims, and current storage and I/O spending does not justify replacing it. Separate large bodies into unindexed Convex tables first while released APIs still need inline content. Moving bodies to immutable, compressed R2 objects is a later step that also needs cloud producer and client changes.

This audits `af01812c` against current Convex documentation. Existing dashboard usage metrics were read with the user's approval. No application-data queries, exports, migrations, or deployment changes were run. Account-specific measurements are left out of this document.

Dashboard attribution shows substantial export and migration I/O. Separate that from steady-state application traffic. Among ordinary runtime paths, tool settlement, completion finalization, and tool startup are important targets.

| Priority | Change                                                                                 | Main saving                     | Scope                                 |
| -------- | -------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------- |
| 1        | Separate transcript and artifact bodies from indexed metadata, then move bodies to R2  | Database storage and body reads | Large                                 |
| 2        | Reduce backward completion scans, duplicate downloads, and duplicate tool-result reads | Database I/O                    | Medium                                |
| 3        | Stop hidden sidebar subscriptions and unnecessary idle heartbeats                      | Database I/O and function calls | Small to medium                       |
| 4        | Separate transcript head counters from context summaries                               | Database I/O                    | Small                                 |
| 5        | Replace recurring scans of retained data with cleanup of due items                     | Background I/O                  | Small to medium                       |
| 6        | Expire detailed usage and terminal execution records independently of conversations    | Storage and cleanup I/O         | Medium                                |
| 7        | Verify existing migrations finished and remove unused indexes                          | Storage                         | Small, subject to compatibility gates |

The first implementation batch keeps the existing schema. Body storage changes, compact completed-run usage totals, and terminal-job deletion come in later batches because they need schema changes or released-client compatibility. Every batch preserves full conversation history, reasoning, and tool detail under the existing 180-day idle-thread retention.

## What Convex bills

These are published US marginal prices before included usage. Our dashboard allowances match Starter.

| Resource            | Starter         | Professional   | Implication                                                                                                            |
| ------------------- | --------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Database storage    | $0.22/GB-month  | $0.20/GB-month | Includes rows and indexes. Each index is billed as another copy of its table, regardless of key size.                  |
| Database I/O        | $0.22/GB        | $0.20/GB       | Includes document and index data transferred between functions and the database, beyond the response sent to a client. |
| Convex file storage | $0.033/GB-month | $0.03/GB-month | Holds legacy tool images. Attachments already use R2.                                                                  |
| Function calls      | $2.20/million   | $2/million     | Explicit calls, scheduled executions, subscription updates, and file accesses count.                                   |
| Data egress         | $0.132/GB       | $0.12/GB       | A separate meter. Include it when comparing file delivery and external fetches.                                        |

Starter includes 0.5 GB of database storage, 1 GB/month of database I/O, 1 GB of file storage, and 1 million function calls. Professional includes 50 GB of database storage, 50 GB/month of database I/O, 100 GB of file storage, and 25 million function calls, plus a $25/developer monthly fee. Compare the complete invoice before upgrading. Included resources are shared across the team, not granted independently to every deployment. Other contracts differ. Non-US regions have a 30% usage surcharge.

- Returning only a document's title, through `.map()` or an output validator, shrinks the response but still reads the whole document.
- Cached query reads do not incur database bandwidth. Patching any field of a document a query reads invalidates that cache, even when the query does not return the field.
- Pagination bounds each transaction. It does not reduce total I/O if a scheduled chain still visits the entire retained dataset.
- Do not assume an index multiplies every read or `patch` by the storage multiplier. The docs define I/O separately.

Sources: [pricing](https://www.convex.dev/pricing), [limits and billing details](https://docs.convex.dev/production/state/limits), [query caching](https://docs.convex.dev/realtime), [queries that scale](https://stack.convex.dev/queries-that-scale), [regions](https://docs.convex.dev/production/regions), and [team usage](https://docs.convex.dev/dashboard/teams/teams#usage).

## 1. Move large bodies out of indexed documents

### Transcript parts

[`threadTranscriptParts`](apps/web/convex/schema.ts#L363) holds prompt text, completion items including reasoning, and tool input/output. It has four declared indexes. Large bodies therefore pay for the base rows plus four billed table copies.

[`appendTranscriptPart`](apps/web/convex/lib/transcriptParts.ts#L194) also reads existing bodies to check retry conflicts, inserts a body, updates the head counter, and reads the inserted document. Small metadata operations should not need large bodies.

Split a part into:

- Indexed metadata: thread, number, source key, run, kind, work membership, body hash, byte size, and object reference.
- Immutable body: prompt, completion, or tool data, stored once.

Keep the existing stable part numbers and source keys. They already support ordering and retry deduplication. A hash can reject conflicting retries without downloading the old body. Validate bytes against the hash before publishing the reference.

The smaller first step is an unindexed Convex body table addressed by document ID. This preserves database transactions and removes the four declared index copies of the heavy payload. It does not remove body-read I/O when callers hydrate every part. R2 removes those body reads from Convex too.

### Artifacts

[`artifacts`](apps/web/convex/schema.ts#L470) stores up to 500,000 bytes of content in a row with two declared indexes. [`listArtifactMetadata`](apps/web/convex/artifacts.ts#L410) fetches those rows, content included, and then returns only IDs and titles.

Use a small artifact row with title, source path, revision, content hash, and object reference. Fetch content only for a displayed artifact or a bound file that changed. Keep the existing no-op suppression in [`writeArtifactFields`](apps/web/convex/artifacts.ts#L192).

Attachments already use direct, signed R2 uploads and downloads in [`files.ts`](apps/web/convex/files.ts#L29) and [`lib/r2.ts`](apps/web/convex/lib/r2.ts). Reuse that transport and authorization model rather than adding a second object-store service. Do not serve bodies through a Convex action, which keeps fetches, action compute, and delivery on Convex meters. Conversation and artifact retention still need their own ownership rules.

### Illustrative storage economics

These use Professional US rates as payload-only examples, not forecasts. They exclude metadata, system-index accounting, included allowances, compression, request charges, and engineering cost. Starter database costs are 10% higher.

| 100 GB of raw bodies            | Current declared-index model | Unindexed Convex body table | R2 Standard       |
| ------------------------------- | ---------------------------- | --------------------------- | ----------------- |
| Transcript bodies, four indexes | About $100/month             | About $20/month             | About $1.50/month |
| Artifact bodies, two indexes    | About $60/month              | About $20/month             | About $1.50/month |

[R2 Standard](https://developers.cloudflare.com/r2/pricing/) costs $0.015/GB-month, $4.50/million Class A operations, and $0.36/million Class B operations, with free direct egress. Tiny per-token or per-delta objects can make request charges dominate. Write completed bodies or size-bounded immutable segments, not one object per token, and never rewrite the whole conversation on each append.

## 2. Make reads incremental

### Remove legacy backward scans from current agent traffic

Current Rust agents omit `work` when [finalizing a completion](crates/sprocket-agent/src/convex.rs#L450). [`finalizeCompletionCall`](apps/web/convex/agentRuntime.ts#L853) therefore calls [`deriveLegacyCompletionWork`](apps/web/convex/lib/legacyTranscriptWork.ts#L28), which scans earlier full completion documents backward to reconstruct grouping. A run with many completions without work ranges can repeatedly reread its growing prefix. Tool startup also [reads its originating completion](apps/web/convex/lib/legacyTranscriptWork.ts#L144) to recover a section and validate the invocation.

Keep compact per-run grouping and invocation metadata instead of rebuilding them from bodies. Remove legacy grouping for new clients when the released-client gate allows it. Preserve old part numbers and existing history. Do not add indexes over heavy completion rows to speed up this reconstruction.

### Show recent history while downloading the complete thread

The UI already reads transcripts through the local server, not a direct subscription to every Convex transcript page. [`TranscriptStore`](apps/web/src/lib/home/transcript-store.ts#L116) uses local snapshots and append events. Preserve that path. The remote watcher in [`work_sync.rs`](crates/sprocket-host/src/work_sync.rs#L145) fills all uncached parts in `0..total`. [`download_monitor_page`](crates/sprocket-transcript/src/monitor.rs#L96) also fills the whole thread before applying monitor cursor/output limits, because patch pairing depends on earlier history.

Keep these whole-history downloads. Render recent or cached messages while they finish, and deduplicate overlapping downloads. Shared host watchers, gap checks, and locally saved run parts already prevent many duplicates; keep them.

The cloud API's [`getPartsPage`](apps/web/convex/transcript.ts#L40) loads bounded document ranges. Each request also reads `threadRecords` for ownership. A status or settings change can invalidate an otherwise immutable history query. With object bodies, authorize a bounded manifest or read capability once, then let the host cache immutable bodies by hash.

For artifacts, [`TranscriptClient::list_artifacts`](crates/sprocket-host/src/transcript_client.rs#L79) pages through the project and downloads full content. A single project registry revision should not force every unchanged artifact body through Convex again. Keep full metadata refreshes, but fetch content only for changed bound artifacts or opened previews. Until the storage split, those metadata queries still read inline bodies inside Convex.

### Store tool results once

[`applyExecutorJobSuccess`](apps/web/convex/lib/executorJobs.ts#L35) writes the result to `executorJobs.result` and then records it in the transcript. Terminal cleanup later [checks the transcript and clears the job copy](apps/web/convex/lib/runTerminal.ts#L54). Cleanup bounds the time both copies remain, but does not avoid the duplicate initial write or cleanup reads.

Atomically settle a job and link its canonical finished transcript part or body. Derive the separate `result` response required by released clients during rollout. Keep inputs while execution and retry validation still need them. Reuse jobs already loaded for invocation validation rather than querying them again during transcript writes. If saving a completion or tool result fails, pause execution and retry the save without rerunning finished operations. Once content and charges are saved, a reporting failure must not stop execution.

## 3. Reduce unnecessary subscriptions and heartbeats

### Hidden sidebar subscriptions

Root inbox pages start on authentication and stay live in Settings. Closing the sidebar leaves its row tree mounted. Each mounted row watches [`subtreeSummaryForThread`](apps/web/convex/lib/threadHierarchy.ts#L242), which reads thread, hierarchy, and actionable-work state. See [`app.tsx`](apps/web/src/app.tsx#L666) and [`inbox-sidebar.tsx`](apps/web/src/lib/components/home/inbox-sidebar.tsx#L768).

Pause those queries when the sidebar is hidden, retain the last result for reopening, and keep selected-thread updates independent. Child pages already mount on expansion, and closed Settled sections already skip their queries. Preserve those limits. If visible-row fanout remains costly, fetch compact activity summaries for bounded groups of visible rows.

### Machine heartbeats

The host heartbeats every 30 seconds in [`machines.rs`](crates/sprocket-host/src/machines.rs#L15), including while idle. [`heartbeatProcess`](apps/web/convex/machines.ts#L143) patches the same machine row that holds metadata and active run IDs. UI startup [registers the machine](apps/web/src/app.tsx#L1024) without requiring an active run. No current production caller of `machines.listMine` was found in this checkout, so the proven cost is recurring mutations, not picker invalidation.

Remove registration or idle renewals where no feature needs them, and reuse a recently confirmed registration. Machine-process fencing and connector authorization still need a live claim where they depend on one. Moving the heartbeat to another row does not reduce explicit calls.

One continuously connected host makes 86,400 heartbeat mutations in a 30-day month. At 1,000 such hosts, that is 86.4 million explicit calls, or about $173 at Professional marginal call pricing, before allowances, I/O, or other workload.

Consider longer idle leases only after separating them from active-run safety deadlines. Do not stretch run recovery time just to save heartbeat calls.

### Thread and run summaries

[`threadSummary`](apps/web/convex/lib/threadListing.ts#L167) reads the latest run and hierarchy state for every listed thread. Some fields are intentionally materialized in `threadRecords` already. Use stable, small status/error projections for lists, and load recovery/claim state only where needed. Run claim renewals already patch a separate execution-state row. Check which UI queries join it back in.

Do not add a generic cache layer first. Fix the read dependencies so Convex's existing cache can work.

## 4. Separate transcript head counters from context summaries

[`threadTranscriptStates`](apps/web/convex/schema.ts#L358) combines `totalParts` with potentially large `contextSummary`. Every append patches its counter. [`transcriptStateResult`](apps/web/convex/transcript.ts#L11) returns the summary alongside the head.

Make the frequently read head small. Fetch a summary only when its revision changes or a run needs model context. Existing context cutoffs and reasoning-strip markers must remain available to the run.

[`stripReasoningThrough`](apps/web/convex/lib/contextHandoff.ts#L34) writes a cutoff marker. It does not delete stored reasoning, so context compaction limits model history without reclaiming transcript-body storage.

## 5. Stop rescanning retained data for cleanup

### Orphan storage sweep

[`cleanupUnregistered`](apps/web/convex/storageCleanup.ts#L10) visits all Convex storage metadata older than a day and checks `imageUploads` for each object. [`crons.ts`](apps/web/convex/crons.ts#L10) runs it hourly. Retained valid objects can be revisited about 720 times per month.

Attachments already moved to R2. [`toolImageUrlsForRun`](apps/web/convex/imageUploads.ts#L26) still accepts legacy tool-image uploads, but current agents send images inline and call neither upload mutation. The [compatibility gate](BACKWARDS_COMPATIBILITY.md#L115) already calls for deleting that path after released agents age out. Retire it rather than migrate an obsolete protocol to R2. Until then, checkpoint newly aged objects and run a less frequent repair sweep. Once the gate passes and legacy objects are gone, remove the sweep.

### Thread retention sweep

[`retention.sweep`](apps/web/convex/retention.ts#L19) selects old roots using `lastMessageAt`, then reads hierarchy state to decide whether the tree is actually expired. Descendant activity updates the hierarchy's `lastActivityAt` rather than the root's `lastMessageAt`. Old roots with active descendants can stay candidates and be reconsidered daily.

Index the authoritative retention activity/deadline on a small root-retention record, or schedule a root check that verifies the current deadline before deleting. Use the existing activity state rather than inventing another meaning of "active". Keep the deletion batches and headroom checks.

Moving bodies to R2 cuts this storage cost without shortening the 180-day retention.

## 6. Give execution and analytics data their own retention

[`recordModelCallUsage`](apps/web/convex/lib/tokenUsage.ts#L149) inserts an idempotency event and updates thread, hourly user, and daily user totals for every model call. This buys correct retry behavior and fast reporting, but duplicates writes and retains multiple views.

- Retain hourly chart buckets for seven days and daily buckets for thirteen calendar months. The two-day hourly and 400-day daily limits in [`aiUsage.ts`](apps/web/convex/aiUsage.ts#L11) limit query width, not historical lookback.
- Detailed `modelCallUsage` rows currently live until their run/thread is deleted. Compact completed-run totals can avoid summing these rows on each popover read, but require a schema change. Retain compact deduplication receipts for the released-client retry window and archive detailed events separately if audits need them. Do not delete receipts while old runs can still report usage.
- Keep the AI usage popover subscribed only while open, with per-model-call updates. Account charts may lag up to a minute when batching reduces work. Keep authoritative credit charging and idempotency transactional.
- Terminal executor rows keep multiple indexed copies after runtime reconciliation and [`stripTerminalJobPayloads`](apps/web/convex/migrations.ts#L232) clear their payload and result. Delete them seven days after full reconciliation, once released-client polling and retry compatibility allow it. Keep outstanding questions, purchases, and deduplication receipts separate.

Installed components are not a large storage target. Exa has an empty schema, Workpool deletes completed work/payload records, and PostHog stores feature-flag state rather than captured events.

## 7. Audit indexes and old data

[`threadRecords`](apps/web/convex/schema.ts#L236) has seven declared database indexes and a title search index. Keep its rows small. Large historical context summaries there are especially costly until [`moveTranscriptContext`](apps/web/convex/migrations.ts) finishes.

Do not remove prefix indexes solely because a linter calls them redundant. A longer compound index changes ordering after the shared prefix. `by_userId_parentThreadId` is deliberately retained for stable cancellation cursors while `lastMessageAt` changes. Convex's [index docs](https://docs.convex.dev/database/reading-data/indexes) explain this ordering distinction.

Two removal candidates have no readers in this checkout: `threadRecords.by_userId_lastMessageAt` and `executorJobs.by_runId_and_callId`. Confirm the deployed functions and compatibility requirements before removing them.

Verify existing cleanup migrations through migration status, not new full-table scans, before removing their fallbacks. The migration runner skips completed backfills, so running it on every deploy does not rescan those tables. Tool-image cleanup is the exception. It must rerun to catch images skipped while their threads were running and new legacy uploads, until the legacy tool-image gate passes. The migrations also cover transcript context, retired command logs, command sessions, hosted parse requests, web requests, old billing tables, attachment uploads, and terminal job bodies. Empty compatibility tables hold few stored bytes. Follow the removal gates in [`BACKWARDS_COMPATIBILITY.md`](BACKWARDS_COMPATIBILITY.md).

## Target architecture and migration

```mermaid
flowchart LR
  Host["Host: local transcript cache and live stream"] -->|"signed upload of immutable bodies"| R2["R2: compressed transcript segments and artifact bodies"]
  Host -->|"commit references, usage, and status"| Convex["Convex: billing, claims, metadata, and transcript head"]
  Convex -->|"small reactive updates"| UI["UI"]
  R2 -->|"authorized immutable downloads"| Host
  Host -->|"local snapshots and append events"| UI
```

Use a staged rollout:

1. Split heavy bodies from indexed metadata, starting with artifacts or new transcript parts. Preserve existing APIs for released clients.
2. Upload immutable bytes before publishing their references. A failed database commit may leave an orphan object; it must never leave a visible reference to missing bytes. Bound upload size and verify hash/ownership before commit.
3. Put durable sequence assignment, source-key deduplication, claim checks, and authoritative usage updates in one Convex transaction. R2 is not part of that transaction.
4. Serve old inline bodies and new object bodies during migration. New clients fetch bodies directly and cache by hash. Keep short-lived signed access scoped to the owner. Treat deletion/revocation delay as a product constraint.
5. Backfill historical bodies in byte-bounded, rate-limited batches with checkpoints. Budget for one-time Convex reads/writes and R2 requests. Validate availability and checksums before removing inline bodies.
6. Record released-client compatibility gates and data migration completion. Remove the inline-reader shim only when both gates pass. Do not maintain permanent dual writes.

Start with one immutable body per completed part if request volume permits. If objects are too small, use size-bounded segments with a small range manifest. Keep only the useful lookup metadata in Convex. Do not store a per-token manifest or an ever-growing conversation array there.

## Larger alternatives

| Architecture                                                  | What it removes                                                | What it costs or risks                                                                           | Recommendation                                              |
| ------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Convex metadata + R2 bodies                                   | Heavy indexed storage and most body I/O                        | Cross-store publish/delete protocol and body fetch support                                       | Preferred                                                   |
| Local-first history with optional R2 cloud backup             | Routine cloud body reads/writes for users who do not need sync | New product contract for backup, browser access, and recovery after machine loss                 | Out of scope. Preserve cloud recovery.                      |
| Dedicated sync service + R2, Convex for billing/account state | High-frequency leases, coordination, and metadata churn        | Another service with authentication, fencing, reconnect, and recovery responsibilities           | Consider if small-record I/O dominates after the body split |
| Postgres + R2 + explicit event delivery                       | Convex database meters and duplicated-index storage billing    | Rebuild reactive queries, auth boundaries, scheduler integration, and transactional coordination | Benchmark only after attributing the bill                   |
| Self-hosted Convex + R2                                       | Vendor metered database charges                                | Infrastructure, backups, upgrades, monitoring, on-call, and capacity planning                    | Not automatically cheaper in total cost                     |

Negotiate volume pricing in parallel if usage is large. Changing region saves about 23% of a surcharged usage bill, not 30% of the existing total, and requires migration. Do not sacrifice latency or data-residency requirements for that saving.

Convex's [self-hosting guide](https://github.com/convex/convex-backend/blob/main/self-hosted/README.md) defaults to SQLite and describes optional external SQL and S3 storage. Those choices replace metered charges with infrastructure and operating costs; they do not remove our redundant reads and writes.

## Measure safely before choosing the second phase

Read existing Convex usage, function, and health metrics. Do not run `collect()`, ad hoc counts, production exports, or broad queries to estimate this bill.

Collect:

- Last month's storage, database I/O, function calls, action compute, and egress, split by deployment. Include development and preview usage.
- Existing table/component storage and index breakdowns, if the dashboard exposes them without data scans.
- Highest-I/O functions, their bytes read/written, invocation rates, and query cache-hit rates where available. If aggregate attribution is unavailable, use bounded existing log samples.
- OCC conflicts and scheduler problems from [health](https://docs.convex.dev/dashboard/deployments/health) or [`convex insights --prod`](https://docs.convex.dev/cli/reference/insights). Inspect telemetry, not table contents.
- Existing migration status. Do not rerun destructive migrations as a diagnostic.

[Existing log streams](https://docs.convex.dev/platform-apis/track-usage) can provide `database_io_read_bytes`, `database_io_write_bytes`, and periodic storage snapshots. Do not add another database table to meter every execution. Enabling a new log stream has its own plan, egress, and logging costs.

For a controlled dev session with synthetic fixtures, compare:

| Scenario                           | Desired result                                                        |
| ---------------------------------- | --------------------------------------------------------------------- |
| Append a large tool result         | One durable body upload; small metadata commit                        |
| Open an artifact list              | Metadata bytes only                                                   |
| Change one artifact                | Only its body downloaded                                              |
| Run a conversation with many tools | New history bytes fetched, not the complete prefix repeatedly         |
| Hide the sidebar                   | Its row-summary and inbox subscriptions pause                         |
| Leave a host idle                  | No recurring machine renewals unless a feature requires them          |
| Renew an active run lease          | No immutable transcript-body query invalidation                       |
| Cleanup retained files             | Work proportional to due/orphan items, not all valid files every hour |

Set [deployment usage limits](https://docs.convex.dev/production/usage-limits) on dev and preview environments to contain runaway workloads. Use warnings on production first, because a hard limit takes the deployment offline.

The cost model should be `avoided billed GB × our actual rate`, plus avoided calls/compute/egress, minus R2 requests/storage and added operations cost. Obtain the baseline before assigning project-wide saving percentages.
