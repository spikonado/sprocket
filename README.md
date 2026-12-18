<p align="center">
  <a href="https://usesprocket.dev">
    <img src="./apps/web/static/logo.svg" width="96" height="96" alt="Sprocket logo" />
  </a>
</p>

<h1 align="center">Sprocket</h1>

<p align="center">
  <strong>The best AI agent for hardware and software.</strong><br />
  Sprocket designs 3D parts and electronics, writes and tests software, and helps you build and assemble your project.
</p>

<p align="center">
  <a href="https://usesprocket.dev">Website</a> ·
  <a href="https://github.com/spikonado/sprocket/releases/latest">Download</a> ·
  <a href="https://usesprocket.dev/docs">Documentation</a> ·
  <a href="https://github.com/spikonado/sprocket/issues">Issues</a>
</p>

<p align="center">
  <a href="https://github.com/spikonado/sprocket/releases/latest"><img src="https://img.shields.io/github/v/release/spikonado/sprocket?logo=github&amp;label=release" alt="Latest release" /></a>
  <a href="https://www.npmjs.com/package/usesprocket"><img src="https://img.shields.io/npm/dm/usesprocket?logo=npm&amp;label=npm%20downloads" alt="Monthly npm downloads" /></a>
  <a href="https://github.com/spikonado/sprocket/stargazers"><img src="https://img.shields.io/github/stars/spikonado/sprocket?logo=github&amp;label=stars" alt="GitHub stars" /></a>
  <br />
  <a href="https://github.com/spikonado/sprocket/releases"><img src="https://img.shields.io/github/downloads/spikonado/sprocket/total?logo=github&amp;label=release%20downloads" alt="Total GitHub release downloads" /></a>
  <a href="https://github.com/spikonado/sprocket/graphs/contributors"><img src="https://img.shields.io/github/contributors/spikonado/sprocket?logo=github" alt="GitHub contributors" /></a>
  <a href="https://github.com/spikonado/sprocket/actions/workflows/build-test.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/spikonado/sprocket/build-test.yml?branch=main&amp;logo=githubactions&amp;logoColor=white&amp;label=build%20%26%20test" alt="Build and test status on main" /></a>
</p>

[![Sprocket app with project threads and the agent's work](./assets/sprocket.webp)](https://usesprocket.dev)

## Get started

**macOS or Linux (x64 or arm64)**

Linux requires glibc, `curl`, `tar`, and `python3`.

```sh
curl -fsSL https://usesprocket.dev/install.sh | sh
sprocket
```

**Windows x64 (PowerShell)**

```powershell
irm https://usesprocket.dev/install.ps1 | iex
sprocket
```

`sprocket` opens the desktop app if installed, or your browser otherwise. Run `sprocket update` to update the CLI.

If you prefer npm, use `npm install -g usesprocket` with [Node.js](https://nodejs.org/) 20.11 or newer. To try the browser app without installing, run `npx usesprocket --web`.

You can also download the desktop app for macOS, Windows, or Linux from the [latest release](https://github.com/spikonado/sprocket/releases/latest).

### Run a task from your terminal

From your project folder:

```sh
sprocket login
sprocket run "Fix the failing tests"
```

`sprocket run` prints the final answer to stdout.

## Documentation

[Read the documentation](https://usesprocket.dev/docs) for setup, features, and guides.

For help, email [aarav@spikonado.com](mailto:aarav@spikonado.com) or [open an issue](https://github.com/spikonado/sprocket/issues).

## Star history

<a href="https://www.star-history.com/?repos=spikonado%2Fsprocket&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=spikonado/sprocket&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=spikonado/sprocket&amp;type=date" width="100%" alt="Sprocket's GitHub stars over time" />
  </picture>
</a>

## License

Sprocket is licensed under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md). Third-party material remains under the licenses listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
