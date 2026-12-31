# Agent input

An agent can stop and ask the user something. A question from `ask_question` takes over the composer until the user answers or skips it, and the thread's inbox row reads `Needs input`. A purchase an agent starts with Agentcard shows an approval notice above the prompt.

## Sub-features

- `question-show` shows the question, rendered as Markdown, and its options in the composer and marks the row `Needs input`.
- `question-answer` sends a picked option, typed text, attached files, or any mix. The agent gets each file's local path in the answer text.
- `question-mentions` opens the `@`, `$` and `/` popups in the answer box, like the prompt composer.
- `question-skip` skips the question.
- `question-collapse` collapses the question to its first line and expands it again.
- `purchase-approve` shows `Approve <amount> at <merchant>` with an `Approve` button that opens a dialog with the approval link's QR code and `Open on this computer`.

## How to get to it (user POV)

- Ask the agent something that makes it call `ask_question`. The question appears in that thread's composer.
- Open a thread whose row reads `Needs input` from `Unsettled`.

## Driving it with agent-browser

Precondition: an open thread, and the dev `tiers` table has rows, as in [threads.md](./threads.md). Run every step in that one thread.

- **Ask.** Send `Use ask_question to ask me "Pick **one**" with options A and B, then reply with my answer and the paths of any files I attach.` Poll plain `snapshot` until `group "Agent question"` appears, within about 30 s. It holds the text `Pick one` with `one` in a `strong`, `button "Collapse question" [expanded=true]` and one button per option plus `button "Let me (the agent) decide"`. `button "Skip question"` replaces `Send message`, `button "Attach files"` is enabled, and `button "Select model"` is `[disabled]`.
- **Inbox.** The thread's `group` in `region "Unsettled"` shows `Needs input` next to the project name.
- **Mentions.** Type `$` and then `@` in the composer. Each opens its popup over the question, as in [composer.md](./composer.md). Pick an entry and its text lands in the answer box.
- **Answer.** Attach a file with `agent-browser upload 'input[type=file]' <path>` and wait for its chip. Click `button "A"`. Its `aria-pressed` is `true` and `button "Send answer"` replaces `Skip question`. Click `Send answer`. The question and the chip leave the composer, the row drops `Needs input` and moves to the Working section, `Conversation history` shows `button "Asked 1 question" [expanded=false]`, and the reply names A and a path under `~/.sprocket-dev-verify/.../attachments/` ending in the file's name.
- **Skip.** Send `Ask the same question again with ask_question, then reply skipped if I skip it.` and click `button "Skip question"`. The question leaves the composer and the reply is `skipped`.
- **Collapse.** Ask once more. Click `button "Collapse question"`. The group shows only the question text and `button "Expand question" [expanded=false]`. Click it and the options return. Skip it to finish the run.

## Gotchas

- `ask_question` yields after about 30 s and the agent polls for the answer. If the run ends first, the question collapses and stays answerable; a later answer starts a new run that continues the thread.
- `purchase-approve` is unreachable on dev. It needs a pending Agentcard purchase from `card_checkout`, and billing and checkout fail on dev (Known limits in `SKILL.md`).
