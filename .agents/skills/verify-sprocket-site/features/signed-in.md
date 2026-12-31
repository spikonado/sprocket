# Signed-in page

After a desktop app sign-in against the production deployment, `crates/sprocket-server/src/routes/auth.rs` redirects the browser to `/signed-in#<token>`.

## Sub-features

- `signed-in-page` shows `You're signed in` and `Return to Sprocket. You can close this tab.`, outside the site's navbar and analytics layout, with `noindex,nofollow`, and strips the token from the URL.
- `signed-in-redeem` posts the token to `/api/acquisition` to redeem an install attribution, only with a PostHog key, a loopback referrer and a pending acquisition cookie.

## How to get to it (user POV)

- Sign in from the desktop app against production. Locally, open the URL the redirect produces.

## Driving it with agent-browser

Preconditions:

- Baseline from [README.md](./README.md).

- **Page.** Run `agent-browser open "http://localhost:4335/signed-in#3f1c2b9e-8d4a-4c6b-9e2f-1a2b3c4d5e6f"`. The heading `You're signed in` shows and `agent-browser get url` prints `http://localhost:4335/signed-in` with no fragment.
- **Robots.** `curl -s http://localhost:4335/signed-in | grep robots` prints `noindex,nofollow`.
- **No redeem.** After `net-check.sh`, `browser-requests.log` has no `POST` to `/api/acquisition`.

## Gotchas

- `signed-in-redeem` is `verified-unreachable` here: it needs `PUBLIC_POSTHOG_KEY`, which `launch.sh` unsets so no analytics leave the machine.
