---
name: verify-transcript-store
description: Model-check the local transcript store's concurrency with TLA+. Use when a change touches `TranscriptStore` slots, leases, `remove_thread`, `load_index`, `atomic_write`, local copies, transcript downloads, or local retention in `crates/sprocket-transcript`, or their callers in `sprocket-host/src/local_copies.rs`.
---

# Verify the transcript store

[`model/TranscriptStore.tla`](model/TranscriptStore.tla) models one user's cached copy of one root thread. Cleanup ticks, an open, a run's append, and a local-copy delete run concurrently, and the cloud can expire or delete the thread at any time. Each action is one step the Rust code takes between two `.await`s or lock acquisitions, and its comment names that code.

## Properties

| Invariant        | Plain promise                                                                                  | Harm when broken                                 |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `SingleLiveSlot` | All callers for one thread directory share one `ThreadSlot`, so its `Mutex` excludes them all. | Two writers corrupt chunks or the index.         |
| `IndexTruthful`  | A loaded `ThreadIndex` lists exactly the parts on disk.                                        | `append_parts` skips parts it thinks are saved.  |
| `CopyTruthful`   | `thread.json`'s `saved_parts` means parts `0..saved_parts` are on disk.                        | A local-only copy silently misses parts forever. |
| `NoResurrection` | A call through a slot that `remove_thread` marked `Removed` never changes the directory.       | A deleted local copy, or part of it, comes back. |

## Does the change touch covered code?

Sync commit: `c4f52741b3144ec3b3a86a02096b1bb3fbbc99a2`. The model describes the code at that commit.

Run `git diff c4f52741..HEAD -- crates/sprocket-transcript/src crates/sprocket-host/src crates/sprocket-agent/src/output.rs crates/sprocket-server/src/routes/threads.rs` and match the hunks against this record. A change to a listed function counts when it adds, removes, or reorders an `.await`, a lease, a slot lookup, a lock, or a write. It also counts when it changes what a step reads or writes.

| File                                      | Functions                                                                                                                                                                        | Model actions                                                                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `sprocket-transcript/src/store.rs`        | `thread_slot`, `hold_thread`, `with_thread`, `with_thread_dir`, `remove_thread`, `open_thread`, `append_parts`, `read_parts_range`, `missing_page`, `load_index`, `atomic_write` | `Target`, `Install`, `TakeArc`, `TakeLease`, `ThreadOk`, `CallFails`, `RemoveBody`, `Open*`, `Crash` |
| `sprocket-transcript/src/store.rs`        | `lock_idle_thread`                                                                                                                                                               | `RetLockIdle`                                                                                        |
| `sprocket-transcript/src/retention.rs`    | `remove_threads_opened_before`, `remove_if_opened_before`                                                                                                                        | `RetLockIdle`, `RetBody`, `Age`                                                                      |
| `sprocket-transcript/src/local_copies.rs` | `reconcile_local_copy`, `update_local_copy`, `local_copy`                                                                                                                        | `Rec*`, `UpdateCopy`                                                                                 |
| `sprocket-transcript/src/download.rs`     | `download_parts`, `download_missing_page`                                                                                                                                        | `RecDlLease` through `RecDlDone`                                                                     |
| `sprocket-host/src/local_copies.rs`       | `reconcile`, `sync_statuses`, `expire_local_copies`                                                                                                                              | the `clean` process: one `RecQuery` pass, then `RetLockIdle`                                         |
| `sprocket-host/src/lib.rs`                | the `transcript_cleanup` task                                                                                                                                                    | `RecQuery`, `Ticks`                                                                                  |
| `sprocket-agent/src/output.rs`            | `RunOutput::record_parts`                                                                                                                                                        | `RunArc`, `RunApBody`                                                                                |
| `sprocket-server/src/routes/threads.rs`   | `delete_local_copy_handler`                                                                                                                                                      | `DelArc`, `DelRmBody`                                                                                |

No covered hunk means the check still holds. Run it anyway when the change is near these functions, since it takes under 30 seconds.

## Run

Run `.agents/skills/verify-transcript-store/scripts/check.sh`. Expected output:

```text
ok    code: pass
ok    crash: CopyTruthful
```

The `crash` line is finding F1 below.

Then run `scripts/check.sh --mutants`. Every line must read `ok`, which shows that each patch in `model/mutants/` still breaks the invariants on its `Breaks:` line.

Read every trace with `/statechart`.

## Real bug or modeling error?

Before reporting a violation, replay every step of the trace in the Rust code. For each action, open the function its comment names and confirm three things. The code can take that step in that state. Nothing the model leaves out, such as a lock, a lease, or a caller's ordering, prevents it. The step's effect matches the code.

A real bug survives the replay. Report it in the code's words, with a scratch test that reproduces it if you can. Leave product code alone unless the user asks you to change it.

A modeling error fails the replay, so fix the model and say what was wrong. For example, an early model ran reconcile and retention as two concurrent tasks and produced a false `CopyTruthful` trace. In the code, `local_copies::reconcile` runs `sync_statuses` and then `expire_local_copies` in one `transcript_cleanup` tick, so the model has one `clean` process.

Never weaken an invariant or remove an interleaving to make a real bug pass.

## When the code changes on purpose

1. Change the matching actions so the model takes the same steps as the new code, one action per step, each with a comment naming its code.
2. Run `scripts/check.sh`. Treat a new violation as described above.
3. Run `scripts/check.sh --mutants`. When a patch no longer applies, rebuild it against the new model. Make the same break and keep its `Breaks:` line, then save it with `git diff --no-index`, using `a/TranscriptStore.tla` and `b/TranscriptStore.tla` paths. When a mutant now passes, the model lost the step that guarded it. Find out why before you go on.
4. Update the coverage record above for renamed, moved, or new functions.
5. Move the sync commit to the new commit only after the model describes the code there and both commands give the expected output.

For drift across many commits that skipped this skill, use `/maintain-formal-verification-skill`.

## Known finding F1: a crash can leave a local copy claiming parts it lost

1. `reconcile_local_copy` downloads every part. `update_local_copy` writes `thread.json` with `saved_parts = total`.
2. The machine loses power before the OS flushes a chunk, because `atomic_write` never calls `sync_all`.
3. After restart, `load_index` discards the damaged chunk but keeps `thread.json`.
4. The next reconcile reads `saved_parts == total` and skips the download.
5. The cloud expires the thread. The local-only copy is now missing parts, and nothing will repair it.

Any chunk that `load_index` can't read does the same, such as one that fails to parse after a downgrade. A scratch test at the sync commit printed `fetches=0 saved_parts=3 cloud=Expired parts_on_disk=[] local_only=true`. When a fix lands, the `crash` line passes. Change its expectation in `scripts/check.sh` to `pass` and delete this section.

## Bounds and gaps

TLC checks the part count `N` and cleanup `Ticks` that `model/TranscriptStore.cfg` sets, one open, one run append, one local-copy delete, at most one crash, and 3 slot ids that are reused once dead. Mutex order is free, which covers tokio's FIFO order. A pass says nothing about:

- Attachment file I/O. Only its failure is modeled, which sets `saved_parts = part.number`.
- The `ensure_parts` downloads that opening a thread starts, and monitor repair.
- More than one thread, user, or host process.
- Windows removal, which fails while a file is open.
- Partial I/O failures, loss of the format marker, and Convex-side behavior.
