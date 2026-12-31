# Agent-readable files

`apps/site/src/worker.ts` handles the `Link` header, Markdown negotiation and the docs proxy.

## Sub-features

- `agent-llms` serves `apps/site/public/llms.txt` and `robots.txt`.
- `agent-links` adds a `Link` header on `/` naming `/index.md`, `/llms.txt`, `/.well-known/ai-catalog.json` and `/docs`.
- `agent-negotiation` answers `Accept: text/markdown` with the page's Markdown copy and `Vary: Accept`, falling back to HTML when there is no copy.
- `agent-pricing-md` renders `/pricing.md` from the live catalog in `apps/site/src/pages/pricing.md.ts`, or a 503 when the catalog has no plan lineup.
- `agent-docs-proxy` proxies `/docs/*`, `/.well-known/ai-catalog.json` and `/.well-known/mcp/server-card.json` to the docs host.

## How to get to it (user POV)

- An agent fetches `/llms.txt`, follows the `Link` header on `/`, or requests any page with `Accept: text/markdown`.

## Driving it with curl

Preconditions:

- Baseline from [README.md](./README.md). Agents use plain HTTP, so drive with `curl -s -D <headers>` against `localhost:4335` and save each response in `$OUT`.

- **Links.** `curl -sI http://localhost:4335/` has the `Link` header above and `vary` containing `Accept`.
- **llms.txt.** `/llms.txt` and `/robots.txt` return 200 `text/plain`.
- **Negotiation.** `curl -H 'Accept: text/markdown' http://localhost:4335/pricing` returns `content-type: text/markdown` and `link: <https://usesprocket.dev/pricing>; rel="canonical"`. The same request with `Accept: text/html` returns HTML.
- **pricing.md.** `/pricing.md` lists the plans and FAQs when the catalog has a `go` plan, and otherwise returns 503 `Pricing is temporarily unavailable.` with `Retry-After: 60`.
- **Proxy.** `/.well-known/ai-catalog.json` returns the docs host's catalog, and `/docs` returns the docs home page. The server log shows both as `spikonado.manicule.dev (workerd)` requests.
- **Browser.** `agent-browser open http://localhost:4335/llms.txt` and a screenshot show the same text, so the run has a HAR for `net-check.sh`.

## Gotchas

- `src/integrations/markdown-pages.ts` writes the Markdown copies of prerendered pages, such as `/index.md` and `/terms.md`, at build time. Dev answers them with 404, so `/terms` with `Accept: text/markdown` falls back to HTML.
- `public/_headers` applies only to build output, so dev serves `llms.txt` without its charset.
