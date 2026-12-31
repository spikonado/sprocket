# Composer

The controls around the prompt box: the model and reasoning picker, file attachments, and the `@`, `$` and `/` popups that insert paths, skills and commands. Sending and stopping are in [threads.md](./threads.md).

## Sub-features

- `composer-model` picks a model and a reasoning effort.
- `composer-tier` selects a service tier offered by the model.
- `composer-attach` attaches files, shows upload progress, removes one, and sends them with the prompt.
- `composer-paths` searches the project with `@` and inserts a markdown link to the chosen path.
- `composer-skills` lists skills with `$` and inserts the chosen one.
- `composer-commands` lists commands with `/`, which are the skills marked `disable-model-invocation: true`.

## How to get to it (user POV)

- On the new-thread screen or an open thread, use the row under the prompt box: the paperclip, then the model name.
- Type `@`, `$` or `/` in the prompt box.

## Driving it with agent-browser

Precondition: the composer is idle, on project `verify-sprocket-scratch`.

- **Readiness.** With only Sprocket AI enabled and usage remaining, select an included model. Check the no-key hint. Select a BYOK-only model and type a draft. Check that the hint offers provider settings and Send stays enabled. Open provider settings, return and check that the draft remains. For a BYOK-only tier on an included model, use `Use Standard` and check that the no-key hint returns.
- **Rejected launch.** When an enabled external provider does not support the selected model and no other provider can serve it, check the error names the model after sending. Switch to a supported model, verify the restored text, then click `Send again`. Check for one accepted `/api/agent/run` request and one reply.

- **Model menu.** Click `button "Select model"`. Its title reads `<model> · <effort> · <tier>`, such as `GPT-6 Luna · Medium · Fast`, and omits a Standard tier; models without a reasoning control omit the effort. In `dialog "Model"`, click a model to select it and show `group "Reasoning for <model>"`. Click an effort and check that the trigger title reflects the model, effort and tier. Press Escape to close the dialog before restoring the selection.
- **Runnable models.** The menu lists only models an enabled provider in Providers can run. Tabs are `Featured` (recent then featured models), the three labs with the most listed models, then `More`; empty tabs are dropped. Models no enabled provider runs are counted in `N more models need another provider · Connect`, and `button "Connect"` opens Settings → Providers. `Unlimited` badges show only while Sprocket is enabled.
- **Restore model.** The choice belongs to the open thread. New threads start on the catalog default, such as `GPT-6.3 Astra · Medium`. Reopen the menu, select the original model, and restore its effort and tier.
- **Service tier.** Select a model with nonstandard tiers. `group "Service tier for <model>"` lists tier buttons, with BYOK badges where required. Select Fast or Ultrafast; its `aria-pressed` becomes `true` and the trigger title includes the tier. Switching to a model that supports the tier preserves it; switching to one that does not resets it to Standard. At mobile width, use `dialog "Model settings"` and scroll to the tier controls, then click Done.
- **Attach.** `agent-browser upload 'input[type=file]' <file>`. `list "Attached files"` appears above the prompt with `listitem "<name> · <size>"`, `status "Uploading <name>"` until the upload finishes, and `button "Remove <name>"`.
- **Remove.** Click `button "Remove <name>"`. The list goes away.
- **Send with a file.** Attach again, type `Reply with the single word ok` and click `button "Send message"`. The prompt in `region "Conversation history"` has its own `list "Attached files"` with `button "Download <name>"` for a text file.
- **Paths.** Click the combobox and `keyboard type "@READ"`. `listbox "Workspace files and directories"` shows `option "README.md" [selected]` and one option per matching path, directories ending in `/`. Press Enter. `agent-browser get value` on the combobox reads `[README.md](README.md) `.
- **Skills.** `agent-browser press Control+a`, then type `$`. `listbox "Available skills"` has one `option "$<name> <description>"` per skill from the project's and the user's `.agents/skills` and `.sprocket/skills`. Typing filters it. Enter inserts `$<name> `, or `/<name> ` for a command skill such as `cleanup`.
- **Commands.** Replace the text with `/`. `listbox "Available commands"` lists only command skills, as `option "/<name> <description>"`. Type `zzzz` and it becomes `status "Available commands"` reading `No matching commands`.
- **Dismiss.** Escape closes a popup and leaves the typed text in the box.

## Gotchas

- Tier choices come from the configured gateway catalog. To verify unpublished tiers:
  1. If the verify worktree lacks `apps/web/.env.local`, copy the main checkout's dev env file there first, preserving `VITE_CONVEX_URL`.
  2. Record the previous `PUBLIC_MODEL_GATEWAY_URL` value, if any. Run the gateway branch locally and set the override in the worktree's env file before launch.
  3. After verification, stop the local gateway and restore the previous value, or remove the override if none existed.
- `button "Attach files"` opens a native file chooser that agent-browser can't drive, so Attach uploads into the hidden input.
- The Readiness hint shows only when Sprocket is the one enabled provider. The shared dev account has others enabled, so report Readiness as unreachable rather than changing the user's providers.
