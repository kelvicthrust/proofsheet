# Proofsheet · S5 delivery plan

R1 names M0–M5. The baseline audit and approved D7 are inputs. M1 closes only after specification acceptance. Each build slice includes tests, authorization and matching schema, CLI help, examples, skill and recovery documentation for every exposed behavior. Per owner direction (December 23, 2026), cutover is separated into **M7** after **M6** sets up the private GitHub repository, README and documentation website. No partial milestone may replace Lavish.

## M1: Close the specification

Keep the approved experience fixed while agreeing on recovery and trust.

- Preserve the 78-case inventory and D7 reference with its style guide (P5, P7).
- Record S2 conditional acceptance, apply the five-minute lifetime to every sign-in link and verify the original-source requirement in T4 (P1–P7).
- Obtain separate implementation authorization before M2.

## M2: Prove a recoverable review

Prove the highest-risk boundary before investing in the rest of the renderer.

- M2a. Pin the toolchain, schema tests, private state root, writer and guarded CLI reads. Reject invalid source, stale instance and cross-review access (P1, P4).
- M2b. Validate one document, render one real question, add a note, queue and submit. Verify grant expiry, a 26-hour return, tab loss and a replacement store at the same origin. Recover a lost receipt (F01, P2, P4).
- M2c. Add poll, resume, lease fencing, ack, disposition, revised packet and a minimal skill. Prove bounded wait, copy-to-resume, idle budgets, both crash windows, takeover and recovery after cursor loss (F02, P2, P4, P6).
- M2d. Prove the distinct private access route on the host and browser reconnection without disturbing Lavish (P4).
- M2e. Implement confirmed pickup for Orca Chat, Paseo chat and terminal conversations. Test each with fakes and require separately authorized live evidence before enabling each route (P4).

## M3: Complete reading, decisions and annotations

Extend the proven path without a second delivery mechanism.

- M3a. Complete typed blocks, versioned navigation, history and accessible mobile controls. Exercise F1 and F2 (P1, P7).
- M3b. Add preview isolation, bridge, attachments, range and geometry targets, legacy imports and fallback pins. Test offline asset assembly. Exercise F3 (F04a, P1, P3).
- M3c. Complete question types, conflicts, acceptance, final send and explicit reopening. Test exact blocker IDs and independent version guards. Exercise F4 (F03, P2, P6).
- M3d. Reconcile D7 side by side in Chromium, WebKit and on a real phone. Obtain approval for material extensions (P1–P3, P7).

## M4: Finish tool and distribution parity

Keep risky adapters independently replaceable and test them behind the same permission checks.

- M4a. Diagnostic gates, issue lifecycle and recovery for incomplete runs, F5 (P5).
- M4b. Licensed whiteboard conversion, local libraries, scene conflicts and canonical saved-scene feedback, F6 (F04b, P5).
- M4c. Lifecycle commands, upgrades, migration, rollback and safe cleanup, F7 (P4, P5).
- M4d. Playbooks, optional integrations, export and explicitly authorized hosting adapter verification, F8 (P5).

## M5: Readiness, workflow rehearsal and rollback proof

Require executable evidence from real workflows rather than accepting a demo as the release.

- Exercise multi-document review (spec, diff, modal, diagram), revision acceptance, offline export and full backup/restore rollback rehearsal against the compiled CLI (P1–P7).
- Verify dedicated private Tailscale Serve route with Chromium/WebKit reconnection and clean teardown while preserving Lavish, and verify Orca CLI wire alignment.
- Close the 78-case parity ledger with passing evidence or explicit owner exceptions, and pass independent Full verification (`--verify-applied`).

## M6: GitHub repository, README and documentation site

Prepare the project for repository hosting and newcomer onboarding as a **private** repository first under `kelvicthrust`. See [docs/plan-m6-m7.md](../docs/plan-m6-m7.md).

- M6a. Curate `main`, verify license/third-party notices and hygiene, create private `kelvicthrust/proofsheet`, configure branch protection and CI (release workflow deferred to M7a).
- M6b. Author the production README following `crafting-effective-readmes`.
- M6c. Design, build and verify the Astro Starlight documentation website following `docs-site` (with private-repo `noindex` and private-text build gates).

## M7: Release prereq, cutover, side-by-side Lavish testing and public open-source release

Set up releases as a cutover prerequisite and validate Proofsheet in real daily use alongside Lavish before switching defaults and opening the repository. See [docs/plan-m6-m7.md](../docs/plan-m6-m7.md).

- M7a. Set up `release-setup` workflow and package allowlist as a cutover prerequisite; install locally, configure dedicated Mac mini Tailscale route, and prepare owner-merged cutover PRs for `agent-toolkit` (`global/AGENTS.md`, `visual-review`) and minimal Elsie integration.
- M7b. Replay recent historical Lavish sessions (including Elsie scenarios) through Proofsheet side by side, plus physical phone check and disposable live Orca Chat T4 pickup, with instant rollback to Lavish preserved.
- M7c. Run one final audit of `README.md`, docs and repo files plus pre-public history/privacy audit, then flip `kelvicthrust/proofsheet` from private to public open source, publish public docs and cut the public release.
