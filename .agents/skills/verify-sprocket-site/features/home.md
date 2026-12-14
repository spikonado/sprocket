# Home

The home page at `/` pitches Sprocket as the best AI agent for building real products, shows the FIELD watch render, scrolls the integrations, embeds the demo app on recorded threads, shows projects built with Sprocket, and links the latest desktop release for the visitor's OS.

## Sub-features

- `home-hero` shows the release badge, the heading `The best AI agent for building real products.`, the download button, `Try live demo`, and the watch render with its `Exploded` and `Assembled` views.
- `home-download` links the installer for the detected OS, with the other platforms below it.
- `home-copy` copies `npx usesprocket` in `#download` and flips the button to `Copied`.
- `home-demo` loads `/demo/demo.html` in an iframe at `#demo`. Each `Sample threads` link replays a thread live from one chapter with `?thread=<id>&chapter=<chapter>`. Every thread is completed until a replay starts.
- `home-integrations` scrolls every entry of `integrations/catalog.ts` with its logo, in a new random order on each visit.
- `home-sections` renders `What will you build?`, the `Designed with Sprocket` project tiles, the open-source section, the FAQ and `#download`.

## How to get to it (user POV)

- Open `/`, or choose the `Sprocket` logo in the navbar or footer.
- Reach `#download` from the navbar's `Download` button or the footer's `Download` link.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md), at `set viewport 1440 900`.

- **Hero.** Run `agent-browser snapshot -i -u`. It lists `heading "The best AI agent for building real products."`, `link "Sprocket vX.Y.Z is out"` with `url=https://github.com/spikonado/sprocket/releases/tag/vX.Y.Z`, and `link "Source on GitHub"`. Choose `Assembled` and `Exploded` in turn and check the watch render in each screenshot.
- **Download, desktop.** Wait for hydration with `agent-browser wait --text "Download for Linux"`, since the headless browser reports Linux. Its `url=` is the Linux asset of the release in the badge. Check the href; clicking downloads a large installer.
- **Download, mobile.** Run `agent-browser set device "iPhone 14"`, reopen `/`, and run `$S/hide-dev-toolbar.sh`. The hero shows only `Try live demo`. Choose `Desktop app and CLI`; at `#download`, `Download desktop app` points at `releases/latest`, with a link per platform below it.
- **Copy command.** Run `agent-browser click $($R 'button "Copy command"')`. The next `snapshot -i` shows `button "Copied"`, which turns back after about 2 seconds.
- **Demo.** Choose `Try live demo`. The first link in `navigation "Sample threads"` starts with `aria-current` and a dark fill. Choose each link: on desktop the iframe opens that thread with the chosen chapter's prompt streaming in and the stop button showing, the dark fill moves to it, and `Open full demo` points at it. The page must not jump when the iframe loads. On iPhone 14 a poster link replaces the iframe, and each link navigates to `/demo/demo.html?thread=<id>&chapter=<chapter>`. Opening `/demo/demo.html` with no query shows every thread completed.
- **Integrations.** The marquee moves and pauses on hover, and reloading changes its order. With `agent-browser set media prefers-reduced-motion reduce` it stops and scrolls sideways instead.
- **Sections.** Run `agent-browser screenshot --full $OUT/NN-home.png`. The snapshot has a region per `<h2>` in `apps/site/src/pages/index.astro`, the last being `Start building with Sprocket`. Each project tile crossfades between its two images in `apps/site/src/lib/projects.ts` and shows the second on hover. Below it are the description, linked with `↗` when the project has an `href`, and `By <creator>` linking the creator.

## Gotchas

- The release comes from `api.github.com` at build time and on each dev request. A rate limit fails the render; check the server log before calling that a regression.
- `navigator.clipboard.readText()` is denied in this headless browser, so `Copied` is the proof. The button only flips after `writeText` resolves.
- The demo iframe and project photos load lazily, so a full-page screenshot taken right after `open` can show them empty. Scroll to `#demo` and wait a second first.
