# Pricing

`/pricing` lists plans from the live Convex catalog, switches between monthly and yearly prices, sells credits in any amount from $5, and starts sign-in and checkout.

## Sub-features

- `pricing-catalog` renders plan cards from `pricing:getPublicCatalog` in the server HTML.
- `pricing-interval` switches `Monthly` and `Yearly`.
- `pricing-free` sends `Start free` to `/#download`.
- `pricing-credits` prices a credit amount, then opens checkout or charges the saved payment method.
- `pricing-faq` expands each question.
- `pricing-checkout` signs in through `/api/pricing/sign-in`, then starts a Dodo checkout.

## How to get to it (user POV)

- `Pricing` in the navbar, mobile menu or footer.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md).
- The dev catalog has paid plans without prices. Add credits shows only when its `topUpsAvailable` is true, which needs `DODO_PAYMENTS_TOP_UP_PRODUCT_ID` on the deployment. Read the catalog with `curl -s -X POST <dev Convex URL>/api/query -H 'content-type: application/json' -d '{"path":"pricing:getPublicCatalog","args":{},"format":"json"}'`, taking the URL from `doctor.sh`'s output.

- **Open.** Run `agent-browser open http://localhost:4335/pricing`, then `agent-browser wait --text "Sign-in is not configured"` and `$S/hide-dev-toolbar.sh`. The session check has then finished and the buttons are enabled.
- **Catalog.** In `snapshot`, check that Plans contains only Free ($0) and Go ($5/month), followed by a separate Add credits section when top-ups are available. When the dev catalog lacks Go, expect a disabled `Unavailable` button and no billing interval control.
- **Interval.** When Go has an annual price, run `agent-browser click 'label:has(input[value=annual])'`. Check that Yearly is selected, Go shows the monthly equivalent and yearly total, and Free still reads `$0`.
- **FAQ.** Run `agent-browser click 'details:first-child > summary'`. Check that the first answer explains how to use Free without an API key.
- **Policies.** Check that the paid plan and Add credits link to `/refunds`. Only the paid plan mentions automatic renewal.
- **Start free.** Run `agent-browser click $($R 'button "Start free"')`. The URL becomes `http://localhost:4335/#download`.
- **Credit price.** Run `agent-browser fill '#credit-amount' 25`. Check that the section shows $25 of credits, a $2.53 payment processing fee and a total of $27.53 + tax. At `4.99` the button is disabled.
- **Credit checkout.** Reopen `/pricing`, wait as in Open, and run `agent-browser click $($R 'button "Continue to checkout"')`. The browser goes to `/api/pricing/sign-in?credits=10` and shows the JSON `{"error":"Sign-in is not configured (missing WORKOS_API_KEY)."}` with status 503. On this machine that is the expected result; report the checkout journey as failed with this reason.
- **Network.** The server log gets `POST .../api/query` from the server render and from the session check, both on the dev host.
- **Mobile.** Run `agent-browser set device "iPhone 14"`, reopen `/pricing`, and wait as in Open. `agent-browser eval "visualViewport.width"` prints `390`, and the cards stack in one column.
- **Proof.** Screenshot each step, and the whole page at 1440 px and at `iPhone 14`.

## Gotchas

- Sign-in needs `WORKOS_API_KEY` and `WORKOS_COOKIE_PASSWORD` for the WorkOS environment of the dev deployment. Neither exists on this machine, so every page load shows the alert `Sign-in is not configured (missing WORKOS_API_KEY).`, and sign-in, `Manage billing`, checkout recovery and the `?sign_in=failed` and `?checkout=cancel` notices stay unreachable. Ask the user for the keys before claiming any of them.
- Even with keys, dev tiers have no Dodo product IDs, so paid plans stay `Unavailable`, only credits can reach checkout, and prod prices stay unverified.
- The FAQ questions also appear in the page's JSON-LD, so `find text "<question>"` can land on the hidden script and refuse to click. `snapshot -i` does not list the summaries either. Click them by CSS.
