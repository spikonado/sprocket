# Sprocket site verification map

One recipe per visitor-facing feature of the marketing site. Update a file in the same change that alters the page it describes.

## Baseline preconditions

- Launched, `doctor.sh` exits 0, and the HAR is recording, all as in `SKILL.md`.
- The browser is on `http://localhost:4335/` with the dev toolbar hidden.
- Re-snapshot after every navigation or hot reload.

## Proof and skip reporting

Proof follows Evidence in `SKILL.md`. Report an unreachable path as a failure with the command run and the unmet precondition, and record it in that feature's Gotchas. A journey passes only through the entry point it names, at both the desktop and the mobile viewport when its file lists both.

## Features

- [Home](./home.md): hero, download button, Mac download dialog and platform links, copy command, embedded demo threads, integrations marquee, project gallery, suppliers, source code, FAQ, the closing install section.
- [Navigation](./navigation.md): desktop navbar, mobile menu, footer links, policy pages, skip link.
- [Pricing](./pricing.md): the live plan catalog from Convex, the billing interval, plan CTAs, credit top-ups, FAQ, sign-in and checkout.
- [Share images](./share-images.md): `/og.png`, `/apple-touch-icon.png`, and the meta tags that point at them.
- [Agent-readable files](./agent-files.md): `llms.txt`, the `Link` header, Markdown negotiation, `/pricing.md`, and the docs proxy.
- [Signed-in page](./signed-in.md): the `/signed-in` page the desktop sign-in lands on.
