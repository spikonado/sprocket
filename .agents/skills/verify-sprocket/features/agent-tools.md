# Agent tools

The local agent edits files with `apply_patch`, runs titled commands with `exec_cmd`, writes to or stops them with `control_cmd`, and waits on them with `poll`. Source: `crates/sprocket-workspace/src/patch.rs`, `crates/sprocket-agent/src/tools/{commands,poll}.rs`, and the rows in `apps/web/src/lib/components/home/work-tools.tsx`.

## Sub-features

- `tool-patch-atomic` applies every file in a patch or none of them.
- `tool-stdin` writes to a running command's stdin.
- `tool-poll` waits on a command and reports its outcome.
- `tool-terminate` stops a command and its process tree.

## How to get to it (user POV)

- Ask the agent to edit files or run commands. Each call shows as a row in the reply's work disclosure.

## Driving it with agent-browser

Precondition: an open thread on `verify-sprocket-scratch`, and the dev `tiers` table has rows, as in [threads.md](./threads.md). Run `printf 'one\n' > /tmp/verify-sprocket-scratch/a.txt`.

- **Prompt.** Send `Do these in order and report each tool result. 1) In one apply_patch call, change the line one to two in a.txt and also update the file missing.txt, which does not exist. 2) Start the command read x; echo got $x titled Read line, write hi and a newline to its stdin, then poll it until it exits. 3) Start sleep 300 titled Long sleep, then terminate it. Reply done.` It takes about a minute.
- **Atomic patch.** Expand the work summary, such as `button "Ran 4 commands; Applied 1 patch; Controlled 2 commands"`. It has `button "a.txt (failed)"`, and the reply says `missing.txt` does not exist. `a.txt` still reads `one` on disk.
- **Stdin and poll.** The group has `button "Read line"` rows and `button "Waited on Read line finished"`. The reply reports `got hi`.
- **Terminate.** The group has `button "Long sleep"` rows, and the reply says it was terminated. `pgrep -fx 'sleep 300'` finds nothing.

## Gotchas

- Cleanup step 3 in `SKILL.md` deletes `a.txt`, since this recipe creates it.
- If `a.txt` reads `two`, the model split the patch into two calls, which proves nothing about atomicity. Send the prompt again in a new thread.
