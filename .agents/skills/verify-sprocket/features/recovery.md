# Run recovery

The local server records each live run in `~/.sprocket-dev-verify/run-recovery.json`. After a restart, a round every 30 s asks Convex whether an interrupted run is still recoverable and continues it in the same thread. Source: `crates/sprocket-host/src/run_recovery.rs` and `apps/web/convex/runRecovery.ts`.

## Sub-features

- `recovery-record` stores each live run on disk.
- `recovery-continue` continues an interrupted run once after a restart.

## How to get to it (user POV)

- Leave `switch "Continue agents automatically after restarts and crashes"` on in General settings. Restart the server or the machine during a run.

## Driving it with agent-browser

Precondition: an open thread on `verify-sprocket-scratch`, the switch above on, and the dev `tiers` table has rows, as in [threads.md](./threads.md).

- **Run.** Send `Run the shell command sleep 60 titled Recovery sleep and wait until it finishes, then reply recovered.` Once the `Recovery sleep` row shows, `~/.sprocket-dev-verify/run-recovery.json` holds one record.
- **Kill.** Run Cleanup step 2 in `SKILL.md` and launch again. Wait for `doctor.sh` to exit 0 and reload the app.
- **Recover.** About 30 s after the server starts, the same thread shows a new run, with no new thread in the inbox. The reply `recovered` arrives once. `run-recovery.json` is `{}` after the next round.

## Gotchas

- The original `sleep 60` outlives the server and exits on its own. That is expected.
- A run is recovered at most 3 times. Settled threads and runs older than 24 hours are discarded.
