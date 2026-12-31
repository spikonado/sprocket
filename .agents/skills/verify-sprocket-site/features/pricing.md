# Pricing

`/pricing` lists plans from the live Convex catalog, switches between monthly and yearly prices, sells credits in any amount from $5, and starts sign-in and checkout.

## Sub-features

- `pricing-catalog` renders the `Free and open source` and `Go` cards from `pricing:getPublicCatalog` in the server HTML, with placeholder prices when the catalog lacks them.
- `pricing-interval` switches `Monthly` and `Yearly`.
- `pricing-free` sends `Start free` to `/#download`.
- `pricing-credits` prices a credit amount, then opens a one-time checkout for it.
- `pricing-faq` expands each question.
- `pricing-checkout` signs in through `/api/pricing/sign-in`, then starts a Dodo checkout.

## How to get to it (user POV)

- `Pricing` in the navbar, mobile menu or footer.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md).
- Read the catalog with `curl -s -X POST <dev Convex URL>/api/query -H 'content-type: application/json' -d '{"path":"pricing:getPublicCatalog","args":{},"format":"json"}'`, taking the URL from `doctor.sh`'s output. Its plan ids decide whether Go has prices, and `topUpsAvailable` decides whether the Top-up AI credits section renders. Top-ups need `DODO_PAYMENTS_TOP_UP_PRODUCT_ID` on the deployment.

- **Open.** Run `agent-browser open http://localhost:4335/pricing`, then `agent-browser wait --text "Sign-in is not configured"` and `$S/hide-dev-toolbar.sh`. The session check has then finished and the buttons are enabled.
- **Catalog.** In `snapshot`, check that Plans contains only `Free and open source` ($0) and Go ($5/month), followed by a separate Top-up AI credits section when top-ups are available. When the catalog has no `go` plan, Go keeps its placeholder $5 beside a disabled `Unavailable` button and there is no billing interval control.
- **Interval.** When Go has an annual price, run `agent-browser click 'label:has(input[value=annual])'`. Check that Yearly is selected, Go shows the monthly equivalent and yearly total, and Free still reads `$0`.
- **FAQ.** Run `agent-browser click $($R 'DisclosureTriangle "Can I use Free')`. Check that the answer explains how to use Free without an API key.
- **Start free.** Run `agent-browser click $($R 'button "Start free"')`. The URL becomes `http://localhost:4335/#download`.
- **Credit price.** Needs `topUpsAvailable`. Run `agent-browser fill '#credit-amount' 25`. Check that the section shows $25 of credits, a $2.33 payment processing fee and a total of $27.33 + tax. At `4.99` the button is disabled.
- **Credit checkout.** Needs `topUpsAvailable`. Reopen `/pricing`, wait as in Open, and run `agent-browser click $($R 'button "Continue to checkout"')`. The browser goes to `/api/pricing/sign-in?credits=10` and shows the JSON `{"error":"Sign-in is not configured (missing WORKOS_API_KEY)."}` with status 503. On this machine that is the expected result; report the checkout journey as failed with this reason.
- **Network.** The server log gets `POST https://<dev Convex host>/api/query (workerd)` from the server render.
- **Mobile.** Run `agent-browser set device "iPhone 14"`, reopen `/pricing`, and wait as in Open. `agent-browser eval "visualViewport.width"` prints `390`, and the cards stack in one column.
- **Proof.** Screenshot each step, and the whole page at 1440 px and at `iPhone 14`.

## Gotchas

- Sign-in needs `WORKOS_API_KEY` and `WORKOS_COOKIE_PASSWORD` for the WorkOS environment of the dev deployment. Neither exists on this machine, so every page load shows the alert `Sign-in is not configured (missing WORKOS_API_KEY).`, and sign-in, `Manage billing`, checkout recovery and the `?sign_in=failed` and `?checkout=cancel` notices stay unreachable. Ask the user for the keys before claiming any of them.
- Even with keys, dev has no `go` plan with Dodo product IDs, so Go stays `Unavailable`, only credits can reach checkout, and prod prices stay unverified. When `topUpsAvailable` is also false, the credit steps are unreachable too; report them as `verified-unreachable` with that catalog value.
