---
layout: ../layouts/policy.astro
title: Privacy policy
updated: December 20, 2026
description: How Sprocket handles your project data, account information, cookies and analytics, and what you can control.
---

> Your soldering iron stays on your desk. Your conversation about why it won't heat up can travel to our servers and AI providers, even with your own API key.

Spikonado is the name we work under to build and run Sprocket. This policy explains how we handle information across the Sprocket website, desktop app, web app, command-line tools and hosted services. You can reach us at [privacy@usesprocket.dev](mailto:privacy@usesprocket.dev).

Sprocket runs tools on your computer, syncs conversations and attachments to the cloud, and sends context to AI providers. This also applies when you use your own API key or subscription.

## What happens when you give Sprocket a task

> A build log can include your name, file paths and private code. Tools run locally, but we sync conversations, tool results, attachments and artifacts to the cloud.

The agent can read and edit project files, run commands, use a browser, take screenshots and work with connected accounts. What it can access depends on the tools, permissions and signed-in sessions available on your machine. For example, asking it to debug a build can bring source code, file paths and terminal output into the conversation.

Sprocket keeps local copies of thread data, attachments and command logs. We sync messages, model responses, tool calls and results, attachments and artifacts to our hosted services so you can reopen conversations and continue work. We also store thread titles, project references, run status and usage records. A thread can contain personal information about other people, even if you didn't type it yourself.

## What AI providers receive

> Models get context like code, images and earlier messages. A retry can send it to another enabled provider. Check **Settings → Providers** and each provider's training and retention policies.

To generate answers, plan actions, summarize conversations and create thread titles, Sprocket sends relevant context to AI services. A request can include your instructions, earlier messages, images, file contents and tool results. The response can become part of the next request.

You can use the Sprocket provider or connect your own provider accounts. If a request fails or you run out of usage, Sprocket can retry with another enabled provider that supports the same model. That provider can receive the conversation too. Review the order in **Settings → Providers** and turn off providers you don't want to use for runs.

How a provider keeps requests or uses them for model training can depend on the service, account and agreement in effect. Check the terms for the account you connect. For questions about a model offered through Sprocket, contact us before sending sensitive information.

## Connected services and purchases

> Integrations can read and post under your account. If you order parts, the seller gets order details, Agentcard handles your saved card and we keep a purchase record.

When you connect an integration, we store settings such as its address, connection status and tool permissions. A tool can send information to the service and bring results back into your thread. For example, an agent can read a private issue and post a reply under your account. The service's sharing settings determine who can see that reply.

If you ask Sprocket to shop for you, the store can receive order details, including contact and shipping information. Agentcard stores the cards you save for agent purchases and handles payment with the store's processor. Sprocket doesn't receive the full card number through that flow. We keep purchase details such as the merchant, amount, currency, authorization status, order number and tracking link so you can follow the purchase.

## Google Workspace

> If you ask the agent to summarize an email, an AI provider can receive the message. Disconnecting Gmail won't erase the message or summary from your thread.

When you connect an integration, Google shows you the permissions Sprocket requests. The agent uses the access you grant to carry out tasks under your Google account:

- **Gmail:** Search and read mail, draft and send messages, and manage threads, labels and filters.
- **Google Calendar:** List calendars, check availability, read and change events and respond to invitations.
- **Google Drive:** Search, read, create, edit, share and trash files across My Drive and shared drives. Access isn't limited to files you select in Sprocket.
- **Google Docs, Google Sheets and Google Slides:** Read and edit documents, spreadsheet values and formulas, and presentations.
- **Google Contacts:** Look up names, email addresses and phone numbers in your contacts and Workspace directory and read your Google profile. This integration is read-only.
- **Google Chat:** Read and send messages, add reactions, manage spaces and members, and change read status and notification settings.
- **Google Tasks:** Read and organize task lists, create and move tasks, mark them complete or delete them.

We store Google access and refresh tokens in WorkOS Vault so Sprocket can stay connected between runs. Sprocket on your computer uses an access token to send searches, edits and other tool inputs to Google. Recipients and collaborators can see what the agent sends or shares with them.

Tool inputs, results, approval requests and summaries can put Google data in your local and cloud thread history. To answer your questions and continue the task, we can send that context to [AI providers](#what-ai-providers-receive), including another enabled provider on a retry. Google's [Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) sets limits on how apps can use and share this data, including for AI training.

Disabling an integration leaves its credentials in place. Uninstall it in Sprocket to remove them. To revoke Sprocket's access at Google, visit [your Google Account connections](https://myaccount.google.com/connections). Neither uninstalling nor revoking access deletes existing threads, removes downloaded files or undoes changes in Google. See [Retention and deletion](#retention-and-deletion) for thread cleanup and deletion options.

## Accounts, devices and billing

> We use account, device and payment information to sign you in, find your machines, track usage and help with billing.

- **Sign-in.** We use WorkOS to sign you in. We use your email address, account identifiers and session information to recognize you and control access to your account.
- **Connected computers.** We use a machine ID, computer name, hostname, operating system, processor architecture, app version, last connection time and active run information to show which machines are available and route work to them.
- **Plans and credits.** Dodo Payments handles checkout for Sprocket plans and credit packs. We use customer and subscription IDs, payment status, plan details, credit balances, model usage and costs to provide access, track limits and resolve billing questions.
- **Support.** When you contact us, we use your contact details, message and any files you send to investigate and reply. Remove secrets and unrelated personal information from logs and screenshots before sending them.

## Analytics and session replay

> We use PostHog for analytics, error reports and session replay. We can link activity to your account. The app masks replay text and inputs, but error reports can still contain sensitive details.

We use PostHog to understand how people find and use Sprocket, measure performance and diagnose errors. The website can report page addresses, referring pages, sections viewed, clicks, downloads, install commands copied and page load times. Requests to our services also expose technical details such as your IP address and browser information.

The app reports events such as launches, updates, thread starts, model and provider choices, tool names, token counts, costs, run times and failures. Reports can include thread and run IDs, error messages and diagnostic details. When you sign in, we can associate activity with your user ID and email address.

PostHog session replay can reconstruct what appeared on a page and how you interacted with it. The app is configured to mask text and input values in replays. Don't assume the same masking applies to the marketing website, page addresses or error reports.

## Cookies and browser storage

> Cookies and browser storage keep you signed in, remember preferences and help measure visits and installs. Clearing them won't delete your account.

Cookies are small values your browser stores and sends back with matching requests. Local storage lets a site or app remember information on your device across visits. We use both.

- **Pricing sign-in.** `__Host-sprocket-pricing-login` matches a sign-in attempt to the response from WorkOS. It expires after 10 minutes or is cleared when you return. `__Host-sprocket-pricing-session` keeps you signed in on the pricing page for up to 30 days each time it's set or refreshed. Signing out there clears both cookies.
- **Local app access.** The `sprocket_session` cookie lets your browser connect to the Sprocket server on your computer. Its lifetime is 30 days when set.
- **Install measurement.** If you click a download or copy an install command before signing in, `__Host-sprocket-acquisition` can store a random ID for 30 minutes. We use it to connect that action to a subsequent sign-up. We skip this matching when we detect Global Privacy Control, Do Not Track or a PostHog opt-out. These checks don't turn off all analytics.
- **Analytics and preferences.** PostHog can use cookies and browser storage to recognize a returning browser, group events into sessions and remember an opt-out. The app also uses local storage for interface choices, such as which threads you've expanded. Local storage can persist until you clear it.

You can block cookies or clear cookies and site data in your browser settings. This can sign you out, prevent sign-in or reset preferences, including stored opt-outs. It won't delete your account or information already sent to our services. Sign-in and payment services may also set cookies when you visit their pages.

## Who can receive information

> Our providers and the services you connect can process information in other countries. We may also share information to comply with the law or protect people and systems.

We share information with the providers described here to run Sprocket and with services you ask us to use. These companies may process information outside your country, where privacy laws may differ. We may also disclose information when required by law, to investigate abuse or to protect people and systems.

Where a legal basis is required, we rely on our agreement with you to provide the service, legal obligations for records such as invoices, and our legitimate interests in securing and improving Sprocket where your rights don't override those interests. Where consent is required, you can withdraw it without affecting earlier processing.

## How we protect information

> We encrypt cloud threads and attachments at rest and look for secrets before syncing messages. The filter can miss things and doesn't stop a key from reaching a model. Keep keys out of chat.

Connections to our hosted services use TLS. Convex stores account data, threads and artifacts. Cloudflare R2 stores attachments. Both encrypt this data at rest. We use WorkOS Vault to encrypt saved provider API keys, Claude sign-in credentials and GitHub tokens. ChatGPT sign-in credentials are stored on your computer.

Before syncing messages and command output, Sprocket replaces recognizable secrets with placeholders. It can miss secrets, and the filter doesn't stop a secret from reaching a model or tool. Model reasoning syncs without filtering so providers can replay it unchanged.

Use the credential settings rather than pasting keys into a conversation. If a key is exposed, revoke or rotate it with its provider.

## Retention and deletion

> We check daily for inactive cloud threads to delete after 180 days, skipping active runs. Save your work separately. Deleting an artifact also deletes its linked local files.

Each day we check for cloud threads that have been inactive for 180 days. We delete those threads and their subagent threads unless a run is still active anywhere in that group. This rule doesn't set a deletion deadline for account, billing, analytics or local data. We may retain records after account closure to meet tax and legal obligations, resolve disputes or investigate fraud.

You can delete threads, artifacts and saved provider credentials yourself. Deleting an artifact also deletes its **linked local files**. Save a separate copy first if you want to keep one. Removing a saved credential from Sprocket doesn't revoke the key at its issuer.

Deleting a conversation doesn't undo actions the agent took, such as publishing a file or placing an order. Check your computer for local copies and contact the relevant service about information it holds separately.

## Your privacy choices and rights

> [Email us](mailto:privacy@usesprocket.dev) to ask about your data, get a copy, correct it or request account deletion.

Email [privacy@usesprocket.dev](mailto:privacy@usesprocket.dev) to request account deletion, ask what information we hold, get a copy, correct an error or ask us to limit how we use your information. Tell us which account and data you mean. Don't send passwords or API keys.

Depending on where you live, you may also have the right to object to processing, transfer your data, withdraw consent where processing relies on it, or complain to your local data protection authority.

We'll post updates to this policy here and notify you of material changes as required by law.
