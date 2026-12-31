# Sprocket verification map

This directory holds the maintained recipes for Sprocket's user-facing web behavior, one file per feature. Update a file in the same change that alters the UI it describes.

## Baseline preconditions

- Launched, `doctor.sh` exits 0, and the browser shows `button "New thread"` on `$APP`, all as in `SKILL.md`.
- `$V/scratch-repo.sh` has created `/tmp/verify-sprocket-scratch`, and it is attached and selected as project `verify-sprocket-scratch`. Keep mutations inside it, since the user tests in the same dev account.
- Re-snapshot after every page change. Refs from another tab or from before a reload are stale.

## Proof and skip reporting

Proof follows Evidence in `SKILL.md`. Report an unreachable path as a failure with the command run and the unmet precondition, and record it in that feature's Gotchas. A journey passes only through the entry point it names.

## Features

- [Sign-in](./sign-in.md): the signed-out gate, host and browser device codes, persistence across restarts.
- [Projects](./projects.md): adding from the empty state and the project menu, switching projects, filtering the inbox by project, removing a project from the list.
- [Threads](./threads.md): sending a prompt, the model reply, stopping a run, renaming, settling, snoozing and deleting, model handoff, the transcript after reload, linked PRs.
- [Composer](./composer.md): the model, reasoning and service-tier picker, attachments, and the `@`, `$` and `/` popups.
- [Agent input](./agent-input.md): agent questions in the composer, `Needs input` in the inbox, purchase approvals.
- [Transcript rendering](./transcript.md): code blocks, images, mermaid, visuals and json-render, KiCad cards, the work disclosure, running commands.
- [Artifacts](./artifacts.md): reference cards, the Artifacts view, source and preview, fullscreen, deleting.
- [Workspace panels](./side-panel.md): the persistent Thread tab, view picker, splits, per-thread layouts, and Browser view.
- [Files](./files.md): the project tree, editing and saving a file, the KiCad viewers, save conflicts, the discard prompt, creating, renaming and deleting, search.
- [Settings](./settings.md): settings pages, preferences, subscription sign-ins, thread retention, account-wide integration enablement, local software, custom MCP servers, and catalog setup.
- [Agent tools](./agent-tools.md): atomic patches, command stdin, polling, and terminating commands.
- [Run recovery](./recovery.md): continuing a run after the server restarts.
