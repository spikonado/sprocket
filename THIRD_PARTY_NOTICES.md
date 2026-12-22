# Third-party notices

## Frontend design skill

Sprocket bundles the `frontend-design` skill from
[anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/frontend-design).
It is licensed under
[Apache-2.0](https://github.com/anthropics/skills/blob/main/skills/frontend-design/LICENSE.txt).

## UI SDK skill

Sprocket bundles the `ui-sdk` skill from
[vercel-labs/ui](https://github.com/vercel-labs/ui/tree/main/packages/core/skills/ui-sdk).
It is licensed under
[Apache-2.0](https://github.com/vercel-labs/ui/blob/main/LICENSE).

## Convex skills

Sprocket bundles the skills from
[convex/agent-skills](https://github.com/convex/agent-skills/tree/main/skills).
They are licensed under
[Apache-2.0](https://github.com/convex/agent-skills/blob/main/LICENSE).

## Google skill discovery

Sprocket bundles the `finding-google-skills` skill from
[google/skills](https://github.com/google/skills/tree/main/skills/developers/finding-google-skills).
It is licensed under
[Apache-2.0](https://github.com/google/skills/blob/main/LICENSE).

## Managed browser tools

Sprocket downloads unmodified native releases of
[agent-browser](https://github.com/vercel-labs/agent-browser) on demand. It is
copyright Vercel, Inc., and licensed under
[Apache-2.0](https://github.com/vercel-labs/agent-browser/blob/main/LICENSE).
When serving agent-browser's dashboard, Sprocket changes its web assets to
offer only Chrome and hide AI chat, as listed in
`tools/agent-browser/dashboard-patches.json`.

Versions, release asset sizes, and SHA256 checksums are recorded in
`tools/agent-browser/releases.json`. Chromium downloaded by the
upstream installer retains its own third-party licenses and notices.

## Bun

Sprocket downloads unmodified releases of [Bun](https://github.com/oven-sh/bun)
on demand. Bun is licensed under
[MIT](https://github.com/oven-sh/bun/blob/main/LICENSE.md) and statically links
libraries under their own licenses, including JavaScriptCore under LGPL-2.

The Bun version, archive sizes, and SHA256 checksums are recorded in
`tools/bun/releases.json`.

## Node.js and npm

Sprocket downloads unmodified releases of [Node.js](https://nodejs.org) on
demand. Node.js is licensed under
[MIT](https://github.com/nodejs/node/blob/main/LICENSE) and bundles libraries
under their own licenses, including npm under the
[Artistic License 2.0](https://github.com/npm/cli/blob/latest/LICENSE).

The Node.js version, archive sizes, and SHA256 checksums are recorded in
`tools/node/releases.json`.

## agent-desktop

Sprocket downloads unmodified native releases of
[agent-desktop](https://github.com/vercel-labs/agent-desktop) on demand. It is
copyright Vercel, Inc., and licensed under
[Apache-2.0](https://github.com/vercel-labs/agent-desktop/blob/main/LICENSE).

The agent-desktop version, archive sizes, and SHA256 checksums are recorded in
`tools/agent-desktop/releases.json`.

## GitHub CLI

Sprocket downloads unmodified releases of the [GitHub CLI](https://github.com/cli/cli)
on demand. It is copyright GitHub, Inc., and licensed under
[MIT](https://github.com/cli/cli/blob/trunk/LICENSE).

The GitHub CLI version, archive sizes, and SHA256 checksums are recorded in
`tools/gh/releases.json`.

## PortableGit

On Windows, Sprocket downloads unmodified releases of
[PortableGit](https://gitforwindows.org) from Git for Windows on demand. Git is
licensed under [GPL-2.0](https://github.com/git-for-windows/git/blob/main/COPYING);
PortableGit's bundled components, such as Bash, keep their own licenses.

The PortableGit version, archive sizes, and SHA256 checksums are recorded in
`tools/git/releases.json`.

## uv and Python

Sprocket downloads unmodified releases of [uv](https://github.com/astral-sh/uv)
on demand. uv is licensed under
[MIT](https://github.com/astral-sh/uv/blob/main/LICENSE-MIT) or
[Apache-2.0](https://github.com/astral-sh/uv/blob/main/LICENSE-APACHE). The uv
version, archive sizes, and SHA256 checksums are recorded in
`tools/uv/releases.json`.

uv then installs a [python-build-standalone](https://github.com/astral-sh/python-build-standalone)
build of CPython, which is licensed under the
[PSF License](https://docs.python.org/3/license.html) and bundles libraries
under their own licenses.

## Blender

Sprocket downloads unmodified official [Blender](https://www.blender.org) releases
when the user installs the integration. Blender is licensed under
[GPL-3.0-or-later](https://www.blender.org/about/license/), and its bundled
dependencies keep their own licenses. The Blender version, file sizes, and SHA256
checksums are recorded in `integrations/blender/releases.json`. Corresponding
source releases are available from
[Blender's source archive](https://download.blender.org/source/).

Sprocket runs the live-session MCP server from the commit of the
[Blender Lab repository](https://projects.blender.org/lab/blender_mcp) pinned in
`integrations/blender/integration.json`, licensed under GPL-3.0-or-later. Sprocket
also downloads and enables the project's official Blender extension, pinned in
`integrations/blender/releases.json`.

## Godot

Sprocket downloads unmodified official [Godot Engine](https://godotengine.org)
releases from [godotengine/godot](https://github.com/godotengine/godot) when the
user installs the integration. Godot Engine is licensed under the
[MIT License](https://github.com/godotengine/godot/blob/master/LICENSE.txt), and
its bundled third-party components keep their own licenses. The pinned Godot
version, file sizes, and SHA256 checksums are recorded in
`integrations/godot/releases.json`.

## KiCad

The KiCad integration downloads [KiCad](https://www.kicad.org) release builds
when the user installs it. KiCad is licensed under
[GPL-3.0-or-later](https://gitlab.com/kicad/code/kicad/-/blob/master/LICENSE.GPLv3),
and its bundled symbol, footprint, and 3D model libraries are licensed under
[CC-BY-SA-4.0 with an exception](https://www.kicad.org/libraries/license/) for
designs made with them. The builds are unmodified upstream files mirrored to a
release of [spikonado/sprocket-kicad-integration](https://github.com/spikonado/sprocket-kicad-integration),
whose notes link the exact KiCad source commit.

The same release holds a wheel of
[kicad-python](https://gitlab.com/kicad/code/kicad-python), licensed under
[MIT](https://gitlab.com/kicad/code/kicad-python/-/blob/main/LICENSE), built
with `patches/kipy-*.patch` from that repository, and per-platform archives of
[KiCadRoutingTools](https://github.com/drandyhaas/KiCadRoutingTools), licensed
under [MIT](https://github.com/drandyhaas/KiCadRoutingTools/blob/main/LICENSE),
with `patches/routing-tools-*.patch` from that repository applied and its example
boards removed. Their Python dependencies keep their own licenses. The KiCad
version, file sizes, and SHA256 checksums are recorded in
`integrations/kicad/releases.json`, and the dependencies' hashes in
`integrations/kicad/requirements.txt`.

## KiCanvas

The web app ships a build of [KiCanvas](https://github.com/theacodes/kicanvas)
in `apps/web/static/kicanvas/`, made by `tools/kicanvas/build.sh` from the
commit it pins, with the patches next to that script. KiCanvas is copyright
Alethea Katherine Flowers and licensed under MIT; its license is next to the
build. When it opens a file, it loads its icon and text fonts from Google Fonts.

## Newstroke

`crates/sprocket-kicad/src/text/newstroke.txt` holds glyphs of KiCad's
Newstroke stroke font, by Vladimir Uryvaev and released under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/). Only the glyphs
below U+4E00 ship. That leaves out KiCad's CJK ideographs, which come from
Source Han Sans (OFL-1.1) through Lingdong Huang's MIT-licensed code.

## Provider logos

`apps/web/src/lib/components/provider-logo.tsx` inlines the official logos of
AI labs and providers, taken from their brand kits and sites. They are
trademarks of their owners, used only to identify each provider's models.
Sprocket is not affiliated with or endorsed by them.
