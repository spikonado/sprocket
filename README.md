# Sprocket

An AI agent for hardware and software.

Sprocket designs electronics, writes and tests code, and can buy what your project needs with your approval. It works in your project folder using shell commands, browsers, desktop apps, and connected services.

[![Sprocket app with project threads and the agent's work](./assets/sprocket.webp)](https://usesprocket.dev)

## Get started

Download the desktop app for macOS, Windows, or Linux from the [latest release](https://github.com/spikonado/sprocket/releases/latest), or run the browser app with [Node.js](https://nodejs.org/) 20.11 or newer:

```sh
npx usesprocket --web
```

Sign in, choose **Add project → Local folder**, and send the agent a task. The Free plan includes monthly AI usage, so you don't need an API key to start. You can also use your own API keys or provider subscriptions.

Sprocket runs as your user on your real files. Commands aren't sandboxed. Thread content, artifacts, and attachments sync to the cloud. See [Data storage and privacy](https://usesprocket.dev/docs/account/data-and-privacy).

### Run a task from your terminal

From your project folder:

```sh
npm install -g usesprocket
sprocket login
sprocket run "Fix the failing tests"
```

`sprocket run` prints the final answer to stdout.

## Documentation

- [Agent tools and connectors](https://usesprocket.dev/docs/use/agent-tools): builds, browser testing, desktop apps, connected services, and subagents.
- [Hardware development](https://usesprocket.dev/docs/use/hardware): parts, circuit boards, firmware, wiring, and assembly.
- [AGENTS.md and skills](https://usesprocket.dev/docs/use/instructions-and-skills): project rules and reusable workflows.
- [AI models and providers](https://usesprocket.dev/docs/use/models-and-providers): model selection, API keys, subscriptions, and fallback.
- [CLI reference](https://usesprocket.dev/docs/reference/cli) and [troubleshooting](https://usesprocket.dev/docs/troubleshooting).

For usage limits and costs, see [plans and pricing](https://usesprocket.dev/pricing). For help, email [aarav@spikonado.com](mailto:aarav@spikonado.com) or [open an issue](https://github.com/spikonado/sprocket/issues).

## License

Sprocket is licensed under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md). Third-party material remains under the licenses listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
