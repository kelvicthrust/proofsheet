# Third-Party Notices

Proofsheet builds on open-source packages. Runtime and documentation-site direct dependencies are listed below with their licenses as declared in their respective package metadata. Refer to `pnpm-lock.yaml` and `docs-site/pnpm-lock.yaml` for the complete transitive dependency tree.

## Core runtime dependencies

| Package | License | Purpose |
| --- | --- | --- |
| `@excalidraw/excalidraw` | MIT | Interactive diagram whiteboard canvas and scene editor |
| `@excalidraw/mermaid-to-excalidraw` | MIT | Mermaid diagram conversion to editable Excalidraw scenes |
| `ajv` | MIT | JSON Schema draft 2020-12 contract validation |
| `canonicalize` | Apache-2.0 | RFC 8785 deterministic JSON canonicalization for digests |
| `idb` | ISC | IndexedDB wrapper for durable browser drafts and outbox queues |
| `mermaid` | MIT | Diagram parsing and SVG fallback rendering |
| `parse5` | MIT | Standards-compliant HTML parsing and static checks |
| `postcss` | MIT | CSS parsing and sanitization |
| `postcss-value-parser` | MIT | CSS value parsing for style safety checks |
| `react` / `react-dom` | MIT | Browser review shell UI |
| `react-router` | MIT | Client routing for the review shell |
| `sharp` | Apache-2.0 | Local image inspection and processing |

## Documentation site build dependencies (`docs-site/`)

| Package | License | Purpose |
| --- | --- | --- |
| `astro` | MIT | Static documentation site generator |
| `@astrojs/starlight` | MIT | Documentation layout, navigation, and Pagefind search integration |
| `entities` | BSD-2-Clause | HTML entity decoding in the private-artifact verification gate |
| `mdast-util-from-markdown` | MIT | Markdown AST inspection in source-backed doc generators |
| `parse5` | MIT | HTML validation in the site publish gate |
| `sharp` | Apache-2.0 | Static asset image optimization |

## Design & workflow inspiration

Proofsheet's feature parity baseline was informed by the MIT-licensed [lavish-axi](https://github.com/kunchenguid/lavish-axi) browser review workflow while implementing a standalone durable SQLite architecture, parent-layer annotation shell, and contract-driven packet model.
