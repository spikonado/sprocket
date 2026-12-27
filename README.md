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

<a href="https://usesprocket.dev">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/sprocket-dark.webp" />
    <img src="./assets/sprocket-light.webp" width="100%" alt="Sprocket showing project threads, a robot arm the agent designed, and a circuit board in 3D and layout views" />
  </picture>
</a>

## Get started

**Windows and Linux:** [Download the desktop app](https://usesprocket.dev/#download) and open the `.exe` installer or `.AppImage`.

**macOS:** Run this in Terminal on Apple Silicon or Intel:

```sh
curl -fsSL https://usesprocket.dev/install.sh | sh
sprocket
```

For the [CLI and web app](https://usesprocket.dev/docs/install#cli-and-web-app) on any supported platform, see the installation guide.

### Run a task from your terminal

After installing the CLI, run these commands from your project folder:

```sh
sprocket login
sprocket run "Fix the failing tests"
```

`sprocket run` prints the final answer to stdout.

## Documentation

[Read the documentation](https://usesprocket.dev/docs) for setup, features, and guides.

For help, email [aarav@usesprocket.dev](mailto:aarav@usesprocket.dev) or [open an issue](https://github.com/spikonado/sprocket/issues).

## Star history

<a href="https://www.star-history.com/?repos=spikonado%2Fsprocket&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=spikonado/sprocket&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=spikonado/sprocket&amp;type=date" width="100%" alt="Sprocket's GitHub stars over time" />
  </picture>
</a>

## License

Copyright 2026 Aarav Gupta. Sprocket is licensed under the [GNU Affero General Public License v3.0 only](LICENSE.md). Third-party material remains under the licenses listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
