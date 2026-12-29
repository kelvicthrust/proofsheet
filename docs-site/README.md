# Proofsheet Documentation Site (`docs-site/`)

Static documentation site for Proofsheet built with **Astro Starlight**, styled with Proofsheet's approved D7 design tokens (`DESIGN.md`), and backed by source generators and automated privacy/publish checks.

## Prerequisites

- Node.js `26.15.x`
- pnpm `10.34.10`

## Commands

Run from `docs-site/` (or pass `--dir docs-site` from the repository root):

```sh
# Install locked dependencies
pnpm install --frozen-lockfile --ignore-scripts

# Run generator and publish-gate unit tests
pnpm test

# Regenerate source-backed reference pages, build production HTML + Pagefind index, and run publish/privacy gate
ASTRO_TELEMETRY_DISABLED=1 pnpm run build

# Preview the checked production build locally on 127.0.0.1
pnpm run preview
```

From the repository root, validate the page-to-source mapping and check which docs are impacted by a branch diff:

```sh
python3 scripts/docs_impact.py --site docs-site --check-map
python3 scripts/docs_impact.py --site docs-site --base origin/main
```

## Structure

- `src/content/docs/` — Hand-written home page (`index.mdx`) and guides (`guides/*.md`).
- `src/content/docs/generated/` — Ignored generated reference pages rebuilt by `scripts/generate.mjs` from `generation.json`. Never edit files in `generated/` by hand.
- `public/diagrams/` — Reviewed public SVG architecture diagrams listed explicitly in `site.policy.json`.
- `site.policy.json` — Visibility (`private` / `unlisted` in M6), `privateText` denylist, expected `pages`, and allowed `publicFiles`.
- `scripts/check.mjs` — Publish and privacy gate verifying `noindex,nofollow`, zero sitemaps, zero packaged fonts, absence of denylisted text, known machine paths and recognizable review credentials, valid HTML via `parse5`, non-empty Pagefind search index, and valid internal links/fragments.

## Maintaining accuracy

Every pull request that changes user-visible CLI flags, packet schemas, playbooks, or HTTP routes must update the matching guide (if prose changed) and pass `docs-site` build + `docs_impact.py --check-map` in CI.
