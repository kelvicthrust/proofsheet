# Proofsheet · M6 & M7 Execution Plan

Follows the completion of **M5** (readiness, multi-document workflow & rollback rehearsal, dedicated Tailscale Serve proof, real Orca `1.4.316` CLI alignment, and full independent verification). Per owner direction (December 23, 2026), repository publication and docs are scoped into **M6**, and cutover plus public open-source promotion are scoped into **M7**.

---

## M6 · GitHub Repository Setup, README & Documentation Site

**Goal**: Publish Proofsheet to GitHub as a **private** repository under `kelvicthrust`, establish CI, overhaul `README.md`, and build a source-backed documentation website — without altering your active Lavish workflow, setting up releases yet (deferred to M7a), or exposing private host details.

### M6a · Repository Hygiene, Private GitHub Repo & CI

1. **Pre-push hygiene & license audit**
   - Audit Git history and working tree for secrets, local tokens, personal hostnames (`<tailnet-host>`), or local home paths in shipped code/examples (keep internal review dumps excluded from published packages).
   - Add `LICENSE` (recommended: `MIT`), `SECURITY.md`, and `THIRD_PARTY_NOTICES.md` covering bundled/runtime dependencies (`@excalidraw/excalidraw`, `@excalidraw/mermaid-to-excalidraw`, `mermaid`, `sharp`, `parse5`, `postcss`, `ajv`, `react`, `react-router`).
2. **Create private GitHub repository (`kelvicthrust/proofsheet`)**
   - Curate `main` from verified `init-html-review-annotations` (clean history, `0` uncommitted changes).
   - Create private repo using already-authenticated `gh` account `kelvicthrust`:
     `gh repo create kelvicthrust/proofsheet --private --source . --remote origin --push`
   - Configure branch protection on `main` (require PR + passing CI checks, no force push).
3. **CI workflow (`.github/workflows/ci.yml`)**
   - Add `.github/workflows/ci.yml`: pinned Node `26.15.x` + pnpm `10.34.10`, `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm generate`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test` (104+ Node tests), and `pnpm test:browser` (Chromium + WebKit).
   - *Release workflow & package distribution (`release-setup`) are intentionally deferred to M7a as a prerequisite to cutover.*

### M6b · Production README (`crafting-effective-readmes`)

Rewrite `README.md` for two audiences — **human engineers** adopting Proofsheet and **coding agents** integrating its CLI/skill:
- Concise pitch & key differences vs ephemeral HTML reviewers (durable SQLite inbox, item-level `ack`/`reply`, parent-layer annotation above native `<dialog>`, 5-min single-use sign-in links, zero parked overhead).
- Quickstart (< 2 min): install / run from checkout, validate & open `examples/field-guide/proofsheet.json`, complete a review loop.
- Visual overview: clean architecture diagram + D7 screenshot preview.
- Agent integration block: copy-pasteable skill install / `proofsheet design` / `proofsheet playbook` / `poll` → `ack` → `reply` → `revise` loop.
- Security & privacy model summary (loopback default, private Tailscale HTTPS, fail-closed T4 pickup & hosted share, `backup` / `restore` rollback).
- Development, testing, and license links.

### M6c · Documentation Website (`docs-site` · Astro Starlight)

Follow the installed `docs-site` skill workflow:
1. **Release intake & content model**: Record site scope in `docs-site/PRODUCT.md` and glossary; map every page to its owning repository source (`PRODUCT.md`, `DESIGN.md`, `TECH.md`, `docs/tech/http.openapi.json`, `packages/cli/src/main.ts`, `skills/proofsheet/SKILL.md`).
2. **Visual direction**: Match Proofsheet's approved D7 editorial aesthetic (warm paper `#fffefa`/`#f7f6f1`, deep ink, restrained teal accent, high-legibility 17 px measure) rather than generic defaults; run Impeccable visual direction check + Lavish review before build.
3. **Scaffold & pages (`docs-site/` using Astro Starlight)**:
   - Custom landing page (problem, D7 visual preview, 3-step loop, quickstart).
   - **Guides**: Quickstart, Authoring Packets (`proofsheet.json` & all 8 playbooks), Interactive HTML Previews & Modals, Whiteboards & Diagnostics, Private Remote Access (Tailscale Serve), Delayed Pickup (T4) & Recovery, Backup/Restore & Rollback, Migrating from Lavish.
   - **Generated reference**: CLI command reference (from `packages/cli/src/main.ts`), Wire HTTP API & schemas (from `docs/tech/http.openapi.json`, `packet.schema.json`, `batch.schema.json`), and Agent Skill guide.
   - **Code-backed diagrams** via `archify`: review submission & receipt recovery sequence, preview iframe trust boundary, and idle-budget architecture.
4. **Private-repo safeguards (mandatory while `kelvicthrust/proofsheet` is private)**:
   - `<meta name="robots" content="noindex, nofollow">` on every built HTML page.
   - Sitemap disabled (`sitemap: false`) and private-text build gate checking for leaked hostnames/paths/secrets.
   - GitHub Pages deployment & `DOCS_SITE=true` repo variable enabled only on explicit owner confirmation.
5. **M6 verification gates**: Clean-clone Starlight build, broken-link check, accessibility & responsive check (320–1440 px), independent content audit, and `delegate-agent-verification` Full review.

### M6 Decisions Needed Before Starting M6

*(Per owner feedback, release workflow and package distribution setup moved out of M6 into M7a as a prerequisite to cutover.)*

| ID | Decision | Recommended default |
| --- | --- | --- |
| **Q1** | GitHub repository name under `kelvicthrust` | `kelvicthrust/proofsheet` (private initially) |
| **Q2** | Open-source license (staged now for M7c public flip) | `MIT` (matches Lavish/Excalidraw ecosystem) |
| **Q3** | Docs site preview hosting during private M6 | Local/Tailscale preview + CI artifact during M6; flip GitHub Pages public with sitemap in M7c (avoids exposing a public Pages URL while repo is private) |

---

## M7 · Release Prereq, Cutover, Side-by-Side Lavish Testing & Public Open-Source Release

**Goal**: Set up the release pipeline as a prerequisite to cutover, cut over daily agent review workflows cleanly via `agent-toolkit` (and minimal Elsie update), prove Proofsheet beats Lavish side by side on real historical Lavish & Elsie sessions (including physical phone and live Orca Chat T4 pickup) with instant rollback intact, run one final audit of `README.md` and supporting docs/files, and then promote `kelvicthrust/proofsheet` to a public open-source project.

### M7a · Release Setup Prereq, Local Install, Permanent Route & Cutover PRs

1. **Release setup prerequisite (`release-setup`)**
   - Configure `package.json` `files` allowlist (`dist/`, `skills/proofsheet/`, `playbooks/`, `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md`) and verify `npm pack` contents.
   - Add `.github/workflows/release.yml` following `release-setup`: PR labels `release:patch` / `release:minor` / `release:major` maintain one workflow-owned release PR with **What's New**, tagging and publishing GitHub Releases (and package distribution readiness for public npm in M7c).
2. **Local Mac mini installation & dedicated Tailscale route**
   - Install compiled `proofsheet` CLI globally (or linked managed bin) on Mac mini with isolated state root `~/.proofsheet` (never touching `~/.lavish-axi`).
   - Allocate one permanent dedicated **tailnet-only** Tailscale Serve mapping for Proofsheet (e.g. `https://<tailnet-host>:4488 -> http://127.0.0.1:4488`), **leaving Lavish `:4487 -> 127.0.0.1:4387` completely untouched** throughout M7!
   - Run `proofsheet setup hooks` / `proofsheet setup plugin` only with explicit `--confirm` after preview, or sync `skills/proofsheet/` via `agent-sync-config`.
3. **Global `agent-toolkit` PR (owner-merged per non-negotiable)**
   Exact references identified in current global config:
   - `global/AGENTS.md` (lines 77, 84, 159): update `Visual review and handoff` to prefer **Proofsheet** when available, with **Lavish** retained as fallback for legacy sessions (`Default to Proofsheet when available, falling back to Lavish...`).
   - `skills/visual-review/SKILL.md` (lines 5, 29–32, 96): route new visual reviews and plans through `proofsheet` skill/CLI while keeping `lavish` intact for existing Lavish sessions.
   - `skills/docs-site/SKILL.md`: update review-surface references to accept Proofsheet (fallback Lavish).
   - Sync via `instructions apply` / `agent-sync-config` only **after** Kelvin reviews and merges the `agent-toolkit` PR.
4. **Elsie plugin (minimal 1-line update)**
   - Current grep of `~/.gemini/config/plugins/elsie/` shows only one HTML-review reference (`skills/product-design/references/fidelity.md:21`, already tool-neutral: *"Reuse an existing HTML review surface where helpful"*).
   - Add a single preference line in Elsie's review guidance pointing to `visual-review` / Proofsheet (zero behavioral churn to Elsie's PDLC lifecycle).

### M7b · Side-by-Side Comparison Against Historical & Active Lavish Sessions

Keep **both** Proofsheet (`:4488`) and Lavish (`:4487`) running concurrently on the Mac mini and test real workloads side by side:
1. **Replay recent Lavish session history (including Elsie scenarios)**: Inspect the history of the last several Lavish sessions — specifically including real **Elsie** review scenarios (product/design direction comparisons, specs, prototypes, multi-screen mockups, and plan approvals) — and run those exact scenarios through Proofsheet to see how they render, navigate, annotate, and handle decisions compared to Lavish.
2. **Core artifact coverage**: Ensure side-by-side comparison spans a multi-doc plan, a technical spec + OpenAPI diff, an interactive UI prototype with native `<dialog>`, and a Mermaid architecture whiteboard.
3. **Physical phone check (M3d)**: Exercise the dedicated Proofsheet Tailscale URL (`:4488`) on your physical phone — verify touch swipe sheet, mobile keyboard above Send, safe-area inset, 390 px / zoom legibility, and reconnect after backgrounding the phone.
4. **Disposable live Orca Chat T4 pickup test (M2e)**: Authorize one disposable Orca Chat session, enable the local Orca `PickupConfig` pointing to `/Applications/Orca.app/Contents/Resources/bin/orca`, submit feedback with no listener attached, trigger **Reconnect to original source**, and verify exactly one queued pickup message lands in that chat without interrupting an active turn.
5. **Optional disposable live hosted share check (F8.07–F8.11)**: Only if desired after reviewing target provider terms; otherwise keep `share` disabled by default.
6. **Side-by-side scorecard & rollback guarantee**:
   - Compare Proofsheet vs Lavish on readability, decision tracking, modal annotation, zero lost sends, offline/phone resilience, and agent resume reliability.
   - **Instant rollback**: If any regression appears, revert the `agent-toolkit` default to Lavish (`instructions apply`) and continue using `:4487` — Proofsheet SQLite state and receipts remain intact and readable.

### M7c · Final Audit & Public Open-Source Promotion

Triggered **only after** M7b manual testing passes and Kelvin gives explicit public-release approval:
1. **Final `README.md`, docs & repository audit before release**:
   - Run one more end-to-end audit of `README.md`, `docs-site/`, `skills/proofsheet/SKILL.md`, playbooks, examples, and CLI help after M7a/M7b findings — verifying install/release commands, fresh-reader clarity, screenshots, broken links, and accurate capability claims.
2. **Pre-public privacy & history scrub**:
   - Run automated secret/PII scan across the full Git history (`git log --all -p`) for private hostnames (`*.ts.net`), local home paths, internal review dumps, and tokens.
   - Verify `LICENSE`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, `CONTRIBUTING.md`, and issue/PR templates.
3. **Promote repository & docs to public**:
   - Remove `noindex` and enable sitemap/search on `docs-site`, verify clean public build, and set `DOCS_SITE=true` + GitHub Pages.
   - Flip repository visibility: `gh repo edit kelvicthrust/proofsheet --visibility public --accept-visibility-change-consequences`.
   - Cut and publish public `v0.1.0` GitHub Release (and public npm package via the M7a release workflow).
4. **Post-cutover cleanup**: Keep Lavish available as long as desired; retire Lavish `:4487` only on explicit owner instruction.
