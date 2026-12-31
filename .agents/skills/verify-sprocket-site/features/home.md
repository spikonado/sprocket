# Home

The home page at `/` shows a storm that builds six projects, the integrations marquee, the demo app, the scrolling project gallery and the latest desktop release for the visitor's OS.

## Sub-features

- `home-hero` shows the Product Hunt badge, the heading `The best AI agent for building real products.`, the download button, `Try live demo`, and the storm with its `Robot`, `Arm`, `Watch`, `PCB`, `Game` and `App` choices and a pause button.
- `home-download` links the installer for the visitor's OS and architecture. A Mac browser that hides its architecture, like Safari, gets `Download for macOS`, which opens a dialog offering both DMGs and the CLI command.
- `home-copy` copies the CLI command for the visitor's platform in `#download`.
- `home-demo` loads `/demo/demo.html` in an iframe at `#demo`, in light mode, only once it scrolls into view. Each `Sample projects` link opens a thread with `?thread=<id>`, which replays from one prompt. `Product film` has a second prompt, filled into the composer for the visitor to send.
- `home-integrations` shows KiCad, SolidCraft, Blender and Godot as cards under `Works with your tools`, a heading that links to `/docs/use/integrations`, above the shuffled integrations marquee.
- `home-sections` renders `What will you build?`, the project gallery, suppliers, source code, FAQ and `#download`.

## How to get to it (user POV)

- Open `/`, or choose the `Sprocket` logo in the navbar or footer.
- Reach `#download` from the navbar's `Download` button or the footer's `Download` link.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md), at `set viewport 1440 900`.

- **Hero.** Run `agent-browser snapshot -i -u`. It lists the heading, `link "Find us on Product Hunt"` and `link "Source on GitHub"`. Choose each project in turn, wait for it to land and check each screenshot. The robot and watch lean forward and land layer by layer, so take several screenshots to see their insides before they close. The first visit starts with only the robot's bottom layer in place. Drag to spin it and click a part to burst it.
- **Download, desktop.** Wait for hydration with `agent-browser wait --text "Download for Linux"`, since the headless browser reports Linux. Its `url=` is the latest release's Linux x64 AppImage. Check the href; clicking downloads a large installer.
- **Copy command.** Choose `Other platforms and CLI`. At `#download`, expect `curl -fsSL https://usesprocket.dev/install.sh | sh` on macOS and Linux. On Windows, expect `irm https://usesprocket.dev/install.ps1 | iex` labeled PowerShell. Click `Copy command` and check that `Copied` appears for about 2 seconds. On mobile, check that the full curl command wraps beside the copy button.
- **Other platforms.** At `#download`, check that every platform other than the visitor's links straight to its installer from the same release, and that `Installation guide` and `Release notes` follow.
- **Mac dialog.** Save the HAR and run `agent-browser close`, then start a new HAR with `agent-browser --init-script $S/mac-safari.js network har start --content none` and reopen `/`. Choose `Download for macOS`. The `Download Sprocket for Mac` dialog lists `Apple Silicon` and `Intel Mac` DMG links and the curl command. Click `Copy command` and check for `Copied`, then press Escape and check focus returns to `Download for macOS`. Save this HAR and close the browser again to drop the init script.
- **Demo.** Before scrolling, `agent-browser eval "document.querySelector('iframe').getAttribute('src')"` prints `null`. Choose `Try live demo` and the `src` becomes `/demo/demo.html`. The robot arm replays from its prompt to the finished design beside its 3D model, in about 15 seconds. Choose `Circuit board` and wait about 30 seconds for the simulated PCBWay approval. Approve advances to the receipt, Stop cancels, and leaving it alone continues on its own. Play a move in `Web game` and check that the whole board is visible. In `Product film`, send the prompt that fills the composer after the first answer, then play the film. `Smartwatch` ends on the watch's 3D model. Check that `Open full demo` opens the selected project in a new tab and the host page stays put.
- **Integrations and suppliers.** The four design tools do not repeat in the marquee. Hover to pause the marquee. After `Projects`, check that `Source parts across the web` lists its categories and links to `/docs/use/purchases`. On desktop and mobile, check that every supplier has a recognizable logo beside a readable name.
- **Projects.** Choose `Projects`. Check each card's repository and creator links against `apps/site/src/lib/projects.ts`. Watch a video card switch to its photo and back. Pause, click between those views and check that the video stays paused. Resume and check that the gallery advances with the pointer outside it. Step in both directions and click through each card's views to see them without overlapping renders.
- **Reduced motion.** Run `agent-browser set media reduced-motion`. The marquee stops and scrolls sideways instead, and the gallery pauses. Run `agent-browser set media light` to clear reduced motion before the mobile pass.
- **Mobile last.** Run `agent-browser set device "iPhone 14"`, reopen `/`, and run `$S/hide-dev-toolbar.sh`. The hero shows only `Try live demo`. Choose `Desktop app and CLI`; at `#download`, `Download desktop app` points at `releases/latest`, with a link per platform below it. Swipe the project cards, send a prompt in the demo and open its result tab. Then swipe between projects. Run `agent-browser close` after saving the HAR to reset device emulation.

## Gotchas

- The release comes from `api.github.com` at build time and on each dev request. A rate limit fails the render; check the server log before calling that a regression.
- `navigator.clipboard.readText()` is denied in this headless browser, so `Copied` is the proof. The button only flips after `writeText` resolves.
- The demo iframe and project photos load lazily, so a full-page screenshot taken right after `open` can show them empty. Scroll to `#demo` and wait a second first.
