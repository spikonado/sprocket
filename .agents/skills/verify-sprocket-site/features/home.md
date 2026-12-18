# Home

The home page at `/` shows Meridian One, the integrations marquee, the demo app, the scrolling project gallery and the latest desktop release for the visitor's OS.

## Sub-features

- `home-hero` shows the Product Hunt badge, the heading `The best AI agent for building real products.`, the download button, `Try live demo`, and the watch render with its `Exploded` and `Assembled` views.
- `home-download` offers Terminal instructions on macOS and direct desktop downloads on Windows and Linux.
- `home-copy` copies the CLI command for the visitor's platform in `#download`.
- `home-demo` loads `/demo/demo.html` in an iframe at `#demo`. Each `Sample threads` link replays a thread live from one chapter with `?thread=<id>&chapter=<chapter>`. Every thread is completed until a replay starts.
- `home-integrations` pins KiCad, SolidCraft, Blender and Godot above the shuffled integrations marquee.
- `home-sections` renders `What will you build?`, the project gallery, suppliers, source code, FAQ and `#download`.

## How to get to it (user POV)

- Open `/`, or choose the `Sprocket` logo in the navbar or footer.
- Reach `#download` from the navbar's `Download` button or the footer's `Download` link.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md), at `set viewport 1440 900`.

- **Hero.** Run `agent-browser snapshot -i -u`. It lists `heading "The best AI agent for building real products."`, `link "Find us on Product Hunt"` pointing to `https://www.producthunt.com/products/sprocket-2` with campaign parameters, and `link "Source on GitHub"`. Choose `Assembled` and `Exploded` in turn and check the watch render in each screenshot.
- **Download, desktop.** Wait for hydration with `agent-browser wait --text "Download for Linux"`, since the headless browser reports Linux. Its `url=` is the latest release's Linux asset. Check the href; clicking downloads a large installer.
- **Copy command.** Choose `Other platforms and CLI`. At `#download`, expect `curl -fsSL https://usesprocket.dev/install.sh | sh` on macOS and Linux. On Windows, expect `irm https://usesprocket.dev/install.ps1 | iex` labeled PowerShell. Click `Copy command` and check that `Copied` appears for about 2 seconds. On mobile, check that the full curl command wraps beside the copy button.
- **Desktop downloads.** Check that `Windows` and `Download for Windows` link directly to the `.exe`. At `#download`, choose `Apple Silicon` and `Intel Mac` in turn. Both open the same curl dialog as `Download for macOS` on a Mac. Copy the install command and `sprocket`, check for `Copied`, then press Escape and check focus returns to the trigger.
- **Demo.** Choose `Try live demo`. Threads start completed and no chapter is selected. Choose `Route the watch board` to see the watch electronics replay. Choose `Order boards` and wait for the simulated PCBWay approval. Approve advances to the receipt, Stop cancels, and leaving the replay alone continues after nine seconds. Check that `Open full demo` follows the selected chapter and the host page stays put. On iPhone 14 a poster replaces the iframe and each link navigates to `/demo/demo.html?thread=<id>&chapter=<chapter>`.
- **Fullscreen.** During a replay, choose `Fullscreen` and check that the iframe fills the screen without restarting the replay. Exit with Escape. `Read the pull request` points to #1501.
- **Integrations and suppliers.** The four design tools stay visible with logos no larger than the marquee logos and do not repeat in the marquee. Hover to pause the marquee. After `Projects`, check that `Source parts across the web` lists four categories and links to `/docs/use/purchases`. On desktop and mobile, check that all 16 suppliers have a recognizable logo beside a readable name.
- **Projects.** Choose `Projects`. Check the uECG repository and creator links. Watch the CyberKickers clip switch to the chassis photo and back. Pause, click between those views and check that both the soccer and simulator videos stay paused. Resume and check that the gallery advances with the pointer outside it. Step in both directions and click through the watch and RP2350 views to see traces without overlapping renders.
- **Reduced motion.** Run `agent-browser set media reduced-motion`. The marquee stops and scrolls sideways instead, and the gallery pauses. Run `agent-browser set media light` to clear reduced motion before the mobile pass.
- **Mobile last.** Run `agent-browser set device "iPhone 14"`, reopen `/`, and run `$S/hide-dev-toolbar.sh`. The hero shows only `Try live demo`. Choose `Desktop app and CLI`; at `#download`, `Download desktop app` points at `releases/latest`, with a link per platform below it. Check the demo poster and swipe between projects. Run `agent-browser close` after saving the HAR to reset device emulation.

## Gotchas

- The release comes from `api.github.com` at build time and on each dev request. A rate limit fails the render; check the server log before calling that a regression.
- `navigator.clipboard.readText()` is denied in this headless browser, so `Copied` is the proof. The button only flips after `writeText` resolves.
- The demo iframe and project photos load lazily, so a full-page screenshot taken right after `open` can show them empty. Scroll to `#demo` and wait a second first.
