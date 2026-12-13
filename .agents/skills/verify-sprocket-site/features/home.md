# Home

Open `/` or choose the Sprocket logo. Start with the desktop viewport, then repeat on iPhone 14.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md), at `set viewport 1440 900`.

- **Hero.** Run `agent-browser snapshot -i -u`. Check the one H1 and the version link to `https://github.com/spikonado/sprocket/releases/tag/vX.Y.Z`. Choose `Assembled` and `Exploded` in turn. Check the radio selection and the watch render in each screenshot.
- **Download, desktop.** Wait for hydration with `agent-browser wait --text "Download for Linux"`, since the headless browser reports Linux. Its `url=` is the Linux asset of the release in the badge. Check the href; clicking downloads a large installer.
- **Download, mobile.** Run `agent-browser set device "iPhone 14"`, reopen `/`, and run `$S/hide-dev-toolbar.sh`. Choose `Desktop app & CLI` below the demo link. At `#download`, `Download desktop app` points at `releases/latest`, with a link per platform below it.
- **Copy command.** Run `agent-browser click $($R 'button "Copy command"')`. The next `snapshot -i` shows `button "Copied"`, which turns back after about 2 seconds.
- **Demo.** Choose `Try live demo` and `Fix a failing test`. On desktop the embedded app changes threads. On mobile the link opens the full app. Look for the `Leave them alone` option in the sample question.
- **Projects.** Click `Projects` in the navigation, then each project link. Check the article, images, and source links. `More projects` returns to `/#projects`.
- **FAQ.** Click `details > summary` on the home page and check that the answer appears. Close it again.

## Gotchas

- The home page fetches the latest release from `api.github.com` at build time and on each dev request. A rate limit or missing assets can fail the render. Check the server log.
- `navigator.clipboard.readText()` is denied in this headless browser, so `Copied` is the proof. The button only flips after `writeText` resolves.
- The demo iframe loads near the viewport. Navigate to `#demo` before taking a full-page screenshot.
