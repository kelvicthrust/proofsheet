# Proofsheet Release Guide

This document defines Proofsheet's release contract, label-driven automation,
verification gates, and interrupted-release recovery procedure.

## Release contract

- **Package & binary:** `proofsheet-cli` on the public npm registry
  (`https://registry.npmjs.org/`), exposing the `proofsheet` CLI binary and
  bundling the agent skill (`skills/proofsheet/SKILL.md`) and field-guide
  example (`examples/field-guide`).
- **Authoritative version sources:** Root `package.json` (`version`),
  `packages/cli/src/protocol.ts` (`export const VERSION = '<X.Y.Z>';`), and
  `skills/proofsheet/SKILL.md` (pinned `npx -y proofsheet-cli@<X.Y.Z>`). All
  three must hold the exact same stable `X.Y.Z` semver value.
- **Initial public release:** `v0.1.0`.
- **Release branch & triggers:** `main`. Releases run only after an approved
  release PR merges to `main`.
- **Label mapping on merged PRs:**
  - `release:patch` — compatible bug fixes, doc/skill refinements, and polish
    (`X.Y.(Z+1)`).
  - `release:minor` — compatible features, CLI/UI capabilities, or new playbooks
    (`X.(Y+1).0`).
  - `release:major` — breaking CLI, wire protocol, or schema changes
    (`(X+1).0.0`).
  - Unlabeled PRs are still listed in the next release's **What's New** once a
    labeled PR queues a release, and never trigger a release on their own.
- **Draft release PR:** `.github/workflows/prepare-release.yml` runs
  `scripts/prepare-label-release.ts` on `main` pushes, manual dispatch, and
  completed `Release` runs. It reconciles merged PRs since the latest published
  GitHub Release tag, picks the highest pending `release:*` label, and
  maintains one workflow-owned draft PR on `automation/proofsheet-release`
  updating `package.json`, `packages/cli/src/protocol.ts`,
  `skills/proofsheet/SKILL.md`, and `docs/releases/v<X.Y.Z>.md`.
- **Approvals & private-repo guard:**
  - The repository owner reviews the draft release PR (version, What's New,
    and publication targets), marks it ready, and merges it.
  - While `kelvicthrust/proofsheet` is private or `package.json` contains
    `"private": true`, npm publishing, GitHub Release publishing, and public
    GitHub Pages deployment are blocked fail-closed.

### First release and repository settings

Keep the package private until the repository is ready for public release. With no published release, preparation
waits for an owner-reviewed initial release PR. After public cutover approval,
confirm the repository is public and remove `"private": true` in that PR,
keeping both versions at `0.1.0` and reviewing the existing notes.
Protect `main` against direct pushes and review any version or visibility
change as a release decision. A qualifying push triggers publication.

Enable GitHub Actions PR creation for subsequent drafts. Configure npm Trusted
Publishing for `proofsheet-cli` with `kelvicthrust/proofsheet` and `release.yml`,
including dist-tag access. Confirm npm authorization before merging. A missing
package in the registry does not establish publishing permission.
Before enabling Pages, set the released `docs-site/site.policy.json` visibility
to public and its base to the actual deployment path, configure Pages for
GitHub Actions, and set `DOCS_SITE=true`.

## Publication destinations & access

Outputs publish in order from the exact verified merge commit on `main`:

1. **npm (`proofsheet-cli`):** Public package on `https://registry.npmjs.org/`
   published via **npm Trusted Publishing (GitHub OIDC)** (`id-token: write`,
   no long-lived `NPM_TOKEN`). Publishes under `--tag=next --provenance
   --access=public`, downloads the published tarball from npm to confirm
   byte-for-byte equality against the built tarball, and only then promotes the
   `latest` dist-tag.
2. **GitHub Tag & GitHub Release:** Creates or verifies `refs/tags/v<X.Y.Z>`
   pointing to the exact built commit and publishes the GitHub Release with
   `proofsheet-cli-<X.Y.Z>.tgz`, `SHA256SUMS`, and `docs/releases/v<X.Y.Z>.md`.
3. **Documentation site (GitHub Pages):** Enabled only when the repository is
   public and repository variable `DOCS_SITE` is set to exact lowercase `true`.
   Builds from the released tag, verifies the Pages tarball against a SHA-256
   manifest, deploys only if the tag is still the latest release, and compares
   live served files (plus `404.html`) against the manifest.

## Verification gates

Every release candidate runs on Node `26.15.x` and pnpm `10.34.10`:

1. **Version & notes check:** `node scripts/check-release-version.ts` confirms
   `package.json`, `packages/cli/src/protocol.ts`, and
   `skills/proofsheet/SKILL.md` match, the bump is monotonic (or an initial
   public release removing `"private": true` when no prior GitHub Release
   exists), and `docs/releases/v<X.Y.Z>.md` starts with
   `# What's new in v<X.Y.Z>` followed by non-empty notes.
2. **Pending-label staleness check:**
   `node scripts/prepare-label-release.ts <repo> --check <sha> <version>`
   rejects publishing a version lower than any higher-impact `release:*` PR
   merged before the release commit.
3. **Full source & browser verification:** `pnpm install --frozen-lockfile
   --ignore-scripts`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`,
   `pnpm build`, `pnpm test`, and `pnpm test:browser` (Chromium & WebKit).
4. **Packaged artifact smoke test:** `pnpm pack:cli` and
   `pnpm test:cli-package` (`scripts/test-cli-package.ts`) verify the tarball
   allowlist and selected private text patterns, install `--omit=dev` into
   an isolated temp directory, exercise `proofsheet --help`, `design`,
   `playbook`, `validate`, `open` (HTTP fetch over loopback), `status`, and
   `stop`. The workflow writes `SHA256SUMS` in `release-artifacts/`.

## Interrupted publication & recovery

If publication fails midway (for example after uploading to npm `@next` or
before creating the GitHub Release), rerun the failed jobs of the original
`Release` push run on the exact same release commit. Manual dispatch can
rebuild and deploy the latest released site but cannot publish npm or GitHub
releases.

- `scripts/publish-release-npm.ts` inspects npm registry metadata first.
  - If `<version>` is not yet published (including HTTP 404 for the very first
    package publish), it publishes `--tag=next --provenance --access=public`.
  - If `<version>` already exists on npm, it compares npm's recorded SHA-512
    integrity against the verified tarball. Matching bytes skip re-publish and
    continue to download verification and `latest` promotion; differing bytes
    fail closed immediately.
  - If npm `latest` is already newer than `<version>`, promotion fails closed.
- The `github` job verifies `SHA256SUMS`, confirms `refs/tags/v<X.Y.Z>` (if
  present) points to the exact built commit (failing closed on mismatch), and
  verifies the published stable release by comparing all three downloaded
  assets byte for byte. Stop for owner review if assets conflict or a draft
  remains after an interrupted upload.
- Never force-push or move a published Git tag, and never unpublish a published
  npm version. Fix regressions in a new patch release.

## Owning documents

- [README.md](../README.md) — user overview, quickstart, and agent install path.
- [skills/proofsheet/SKILL.md](../skills/proofsheet/SKILL.md) — agent skill
  invocation and review workflow.
- [docs/releases/](releases/) — reviewed per-version **What's New** entries.
- [docs-site/](../docs-site/) — public documentation site and generated
  reference pages.
