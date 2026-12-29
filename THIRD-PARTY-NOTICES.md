# Third-party notices

What RanknestAI contains or installs that other people made, and the terms it comes with. RanknestAI's own code is under
the licence in [LICENSE](LICENSE).

## In this repository

| What | Where | From | Licence |
|---|---|---|---|
| Inter | `frontend/app/fonts/inter-*.woff2` | [rsms/inter](https://github.com/rsms/inter) | SIL Open Font License 1.1, [in full](frontend/app/fonts/LICENSES.txt) |
| JetBrains Mono | `frontend/app/fonts/jetbrains-mono-*.woff2` | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono) | SIL Open Font License 1.1, [in full](frontend/app/fonts/LICENSES.txt) |
| Logos on the planner and in prompts | `frontend/components/icons/brands.tsx` | [lobe-icons](https://github.com/lobehub/lobe-icons) and [Simple Icons](https://simpleicons.org) | MIT and CC0 1.0, [in full](frontend/components/icons/THIRD-PARTY-NOTICES.md) |
| Logos beside sites and services | `frontend/public/brand-icons/*.svg`, except Google Maps, and `frontend/components/flow/social.tsx` | [Simple Icons](https://simpleicons.org) | CC0 1.0 |
| Symbols of the made-up sites in demo mode, and the crown on local grids | `frontend/sample/icons.ts`, `frontend/components/local/grid/rankScale.tsx` | [Lucide](https://lucide.dev) | ISC, and MIT for the icons from Feather, [in full](frontend/sample/LUCIDE-LICENSE.txt) |
| Google Maps logo | `frontend/public/brand-icons/google-maps-logo-*.svg` | [Google's attribution assets](https://developers.google.com/maps/documentation/tile/policies) | © Google. **Not open source.** Google asks for it on every map that shows its tiles, and that's the only place it's used. Don't change it or use it for anything else. |

The licences of the logos cover the drawings. The logos themselves are trademarks of their owners.

The carousel templates in `frontend/public/carousel-refs` were made for this project (`frontend/scripts/carousel-templates`),
and everything in demo mode (`frontend/sample`) is made up.

## Installed by `npm run setup`

From `frontend/package-lock.json`. Each package brings its licence along in `frontend/node_modules`. Packages that
start with `@img/` are for one operating system each, so only one or two of them are installed.

- **MIT** (134): `@emnapi/runtime` 1.11.3, `@emoji-mart/data` 1.2.1, `@floating-ui/core` 1.8.0, `@floating-ui/dom` 1.8.0, `@floating-ui/react` 0.27.20, `@floating-ui/react-dom` 2.1.9, `@floating-ui/utils` 0.2.12, `@handlewithcare/prosemirror-inputrules` 0.1.4, `@img/colour` 1.1.0, `@kurkle/color` 0.3.4, `@mantine/core` 9.5.0, `@mantine/hooks` 9.5.0, `@next/env` 16.5.3, `@next/safe-image-optimization` 0.0.5, `@next/safe-image-optimization-darwin-arm64` 0.0.5, `@next/safe-image-optimization-darwin-x64` 0.0.5, `@next/safe-image-optimization-freebsd-wasm` 0.0.5, `@next/safe-image-optimization-linux-arm64-gnu` 0.0.5, `@next/safe-image-optimization-linux-arm64-musl` 0.0.5, `@next/safe-image-optimization-linux-riscv64-gnu` 0.0.5, `@next/safe-image-optimization-linux-x64-gnu` 0.0.5, `@next/safe-image-optimization-linux-x64-musl` 0.0.5, `@next/safe-image-optimization-webcontainers-wasm` 0.0.5, `@next/safe-image-optimization-win32-arm64-msvc` 0.0.5, `@next/safe-image-optimization-win32-x64-msvc` 0.0.5, `@next/swc-darwin-arm64` 16.5.3, `@next/swc-darwin-x64` 16.5.3, `@next/swc-linux-arm64-gnu` 16.5.3, `@next/swc-linux-arm64-musl` 16.5.3, `@next/swc-linux-x64-gnu` 16.5.3, `@next/swc-linux-x64-musl` 16.5.3, `@next/swc-win32-arm64-msvc` 16.5.3, `@next/swc-win32-x64-msvc` 16.5.3, `@shikijs/types` 4.3.1, `@shikijs/vscode-textmate` 10.0.2, `@tanstack/react-store` 0.7.7, `@tanstack/store` 0.7.7, `@tiptap/core` 3.35.3, `@tiptap/extension-bold` 3.35.3, `@tiptap/extension-bubble-menu` 3.35.3, `@tiptap/extension-code` 3.35.3, `@tiptap/extension-floating-menu` 3.35.3, `@tiptap/extension-horizontal-rule` 3.35.3, `@tiptap/extension-italic` 3.35.3, `@tiptap/extension-paragraph` 3.35.3, `@tiptap/extension-strike` 3.35.3, `@tiptap/extension-text` 3.35.3, `@tiptap/extension-underline` 3.35.3, `@tiptap/extensions` 3.35.3, `@tiptap/pm` 3.35.3, `@tiptap/react` 3.35.3, `@types/d3-color` 3.1.3, `@types/d3-drag` 3.0.7, `@types/d3-interpolate` 3.0.4, `@types/d3-selection` 3.0.11, `@types/d3-transition` 3.0.9, `@types/d3-zoom` 3.0.8, `@types/hast` 3.0.5, `@types/react` 19.2.17, `@types/react-dom` 19.2.3, `@types/unist` 3.0.3, `@types/use-sync-external-store` 0.0.6, `@types/use-sync-external-store` 1.5.0, `@xyflow/react` 12.11.2, `@xyflow/system` 0.0.79, `chart.js` 4.5.1, `classcat` 5.0.5, `client-only` 0.0.1, `clsx` 2.1.1, `csstype` 3.2.3, `detect-node-es` 1.1.0, `emoji-mart` 5.6.0, `fast-deep-equal` 3.1.3, `fast-equals` 5.4.1, `fflate` 0.8.3, `get-nonce` 1.0.1, `isomorphic.js` 0.2.5, `lib0` 0.2.117, `lodash.merge` 4.6.2, `nanoid` 3.3.20, `next` 16.5.3, `orderedmap` 2.1.1, `pg` 8.22.0, `pg-cloudflare` 1.4.0, `pg-connection-string` 2.14.0, `pg-pool` 3.14.0, `pg-protocol` 1.15.0, `pg-types` 2.2.0, `pgpass` 1.0.5, `postcss` 8.5.23, `postgres-array` 2.0.0, `postgres-bytea` 1.0.1, `postgres-date` 1.0.7, `postgres-interval` 1.2.0, `prosemirror-changeset` 2.5.1, `prosemirror-commands` 1.7.3, `prosemirror-dropcursor` 1.8.4, `prosemirror-gapcursor` 1.4.1, `prosemirror-highlight` 0.15.3, `prosemirror-history` 1.5.3, `prosemirror-inputrules` 1.5.1, `prosemirror-keymap` 1.2.3, `prosemirror-model` 1.26.0, `prosemirror-schema-list` 1.5.1, `prosemirror-state` 1.4.4, `prosemirror-tables` 1.8.5, `prosemirror-transform` 1.14.0, `prosemirror-view` 1.46.0, `react` 19.2.4, `react-chartjs-2` 5.3.1, `react-dom` 19.2.4, `react-icons` 5.7.0, `react-number-format` 5.4.5, `react-remove-scroll` 2.7.2, `react-remove-scroll-bar` 2.3.8, `react-style-singleton` 2.2.3, `rope-sequence` 1.3.4, `rss-parser` 3.13.0, `scheduler` 0.27.0, `styled-jsx` 5.1.6, `tabbable` 6.5.0, `tagged-tag` 1.0.0, `unpdf` 1.8.0, `use-callback-ref` 1.3.3, `use-sidecar` 1.1.3, `use-sync-external-store` 1.6.0, `w3c-keyname` 2.2.8, `xml2js` 0.5.0, `xmlbuilder` 11.0.1, `xtend` 4.0.2, `y-prosemirror` 1.3.7, `y-protocols` 1.0.7, `yjs` 13.6.31, `zustand` 4.5.7
- **Apache-2.0** (18): `@electric-sql/pglite` 0.5.3, `@electric-sql/pglite-pgvector` 0.0.4, `@img/sharp-darwin-arm64` 0.35.6, `@img/sharp-darwin-x64` 0.35.6, `@img/sharp-freebsd-wasm32` 0.35.6, `@img/sharp-linux-arm` 0.35.6, `@img/sharp-linux-arm64` 0.35.6, `@img/sharp-linux-ppc64` 0.35.6, `@img/sharp-linux-riscv64` 0.35.6, `@img/sharp-linux-s390x` 0.35.6, `@img/sharp-linux-x64` 0.35.6, `@img/sharp-linuxmusl-arm64` 0.35.6, `@img/sharp-linuxmusl-x64` 0.35.6, `@img/sharp-webcontainers-wasm32` 0.35.6, `@swc/helpers` 0.5.24, `baseline-browser-mapping` 2.11.6, `detect-libc` 2.1.2, `sharp` 0.35.6
- **ISC** (15): `d3-color` 3.1.0, `d3-dispatch` 3.0.1, `d3-drag` 3.0.0, `d3-force` 3.0.0, `d3-interpolate` 3.0.1, `d3-quadtree` 3.0.1, `d3-selection` 3.0.0, `d3-timer` 3.0.1, `d3-transition` 3.0.1, `d3-zoom` 3.0.0, `lucide-react` 1.27.0, `pg-int8` 1.0.1, `picocolors` 1.1.1, `semver` 7.8.6, `split2` 4.2.0
- **LGPL-3.0-or-later** (10): `@img/sharp-libvips-darwin-arm64` 1.3.5, `@img/sharp-libvips-darwin-x64` 1.3.5, `@img/sharp-libvips-linux-arm` 1.3.5, `@img/sharp-libvips-linux-arm64` 1.3.5, `@img/sharp-libvips-linux-ppc64` 1.3.5, `@img/sharp-libvips-linux-riscv64` 1.3.5, `@img/sharp-libvips-linux-s390x` 1.3.5, `@img/sharp-libvips-linux-x64` 1.3.5, `@img/sharp-libvips-linuxmusl-arm64` 1.3.5, `@img/sharp-libvips-linuxmusl-x64` 1.3.5
- **MPL-2.0** (3): `@blocknote/core` 0.51.4, `@blocknote/mantine` 0.51.4, `@blocknote/react` 0.51.4
- **Apache-2.0 AND LGPL-3.0-or-later** (3): `@img/sharp-win32-arm64` 0.35.6, `@img/sharp-win32-ia32` 0.35.6, `@img/sharp-win32-x64` 0.35.6
- **BSD-3-Clause** (2): `d3-ease` 3.0.1, `source-map-js` 1.3.0
- **Apache-2.0 AND LGPL-3.0-or-later AND MIT** (1): `@img/sharp-wasm32` 0.35.6
- **CC-BY-4.0** (1): `caniuse-lite` 1.0.30001806
- **BSD-2-Clause** (1): `entities` 2.2.0
- **BlueOak-1.0.0** (1): `sax` 1.6.1
- **0BSD** (1): `tslib` 2.8.1
- **(MIT OR CC0-1.0)** (1): `type-fest` 5.8.0

All of these can be used in a program under the AGPL. Two things to know if you pass on a built copy, such as a
container image:

- **BlockNote** (MPL-2.0) is used unchanged. If you change its files, those changes stay under the MPL.
- **sharp** loads **libvips** (LGPL-3.0-or-later) as a separate library file, unchanged. Its source is at
  [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips).

Tailwind CSS (MIT), TypeScript (Apache-2.0), Lightning CSS (MPL-2.0), jiti (MIT) and type definitions (MIT) are used to
build and test the app, and aren't part of it.

## Installed with the optional crawler

`crawler/requirements.txt` names these. pip installs them and what they need from [PyPI](https://pypi.org), into the app's
own data folder. Playwright then downloads [Chromium](https://www.chromium.org) (BSD-3-Clause and others).

| Package | Licence |
|---|---|
| [Crawl4AI](https://github.com/unclecode/crawl4ai) | Apache-2.0, with a required credit (below) |
| [FastAPI](https://github.com/fastapi/fastapi) | MIT |
| [Uvicorn](https://github.com/Kludex/uvicorn) | BSD-3-Clause |
| [Beautiful Soup](https://www.crummy.com/software/BeautifulSoup/) | MIT |
| [lxml](https://lxml.de) | BSD-3-Clause |
| [HTTPX](https://www.python-httpx.org) | BSD-3-Clause |
| [Pydantic](https://github.com/pydantic/pydantic) | MIT |

What those bring along is under the MIT, BSD, Apache-2.0, ISC-like, PSF and MPL-2.0 licences.

> This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project
> (https://github.com/unclecode/crawl4ai).
