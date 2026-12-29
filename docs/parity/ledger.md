# Proofsheet · Parity and readiness ledger (M2–M5)

Tracks the **78-case baseline** from [audit.md](audit.md), [review.md](review.md), and [tools.md](tools.md) (`lavish-axi@0.1.100`, SHA-256 `6334dd84dde5cb83bb4bf07908af0b6e76fd46b9e0d59e8f40c94059d2cef923`), plus the audited `0.1.101` Unicode emoji boundary and the S5 delivery gates in [.pdlc/plan.md](../../.pdlc/plan.md) and [docs/tech/quality.md](../tech/quality.md).

**Environment**: Mac mini (`Mac.attlocal.net`, macOS 27.2.1, Apple M6, 12 cores, 16 GiB RAM), Node `26.15.0`, pnpm `10.34.10`, Chromium + WebKit via Playwright `1.64.1`.

## Summary of current evidence

| Gate | Scope | Evidence | Status |
| --- | --- | --- | --- |
| Static & build | `node scripts/generate.mjs`, `tsc --noEmit`, `eslint`, `prettier --check`, `tsc -p tsconfig.build.json`, `node scripts/build.mjs` | Zero warnings/errors; Vite shell bundle built cleanly | **Pass** |
| Node suites | `node --test --test-concurrency=2 tests/*.test.ts` (15 test files) | **104/104 passed** (includes M5 compiled-CLI multi-doc workflow, rollback rehearsal, and Orca 1.4.x envelope & uncertainty tests) | **Pass** |
| Browser suites | `./node_modules/.bin/playwright test` (Chromium + WebKit, 3 specs) | **10/10 passed** (21.6 s) | **Pass** |
| M5 live Tailscale & Orca check | Isolated `dist/cli/src/index.js` on dedicated private `:4488` (`tailnet only`, Lavish `:4487` HTTP 200 throughout) + live read-only `/Applications/Orca.app/.../orca agent show` | Chromium dropped-send + restart receipt recovery passed; WebKit 390×844 `0` overflow; CLI `resume`/`ack`/`reply` passed; `:4488` teardown verified; real Orca `1.4.316` inspect normalized cleanly (`m5-live-proof/report.json`) | **Pass** |
| Performance budgets | Initial shell JS gzip, 1.07 MiB / 100-question first usable latency, 100-batch local receipt p95 | 121.17 KiB gzip (≤ 300 KiB); 93 ms first usable (≤ 2000 ms); p95 2.49 ms / max 5.79 ms (≤ 500 ms) | **Pass** |
| D7 visual parity | Side-by-side captures vs `prototype/directions/floating.html` at 1440 / 980 / 390 / 320 px in Chromium & WebKit | Desktop `Contents` label visible (`62 px`), wide figures `920 px` vs `640 px` text column, `0` horizontal overflow across all 8 pairs; physical phone scheduled in M7b | **Pass (simulated); physical phone in M7b** |
| M2 idle-budget experiment | External harness comparing 1 vs 100 parked reviews (5 min settle + 30 min sample, 30 s cadence) on `Mac-mini.local` | **8/8 checks passed**: `0.005%` CPU (1r & 100r; `< 0.5%`), **`+0.484 MiB`** mean / **`+0.281 MiB`** end RSS delta (`≤ 25 MiB`), `0` per-review workers (`13` threads each), `0` open source watchers, `0` parked app traffic / DB growth / model calls (`run-b1f249f/report.json`) | **Pass** |
| Independent verification | Full `delegate-agent-verification` (`gpt-6.3-astra`, `medium`, Standard, Vercel `code-review`) | M2–M4 verified at `ce14dea` (Pass 3 `pass`, 0 blockers, `--verify-applied` PASS); M5 delta verified before M6 | **Pass (M2–M4); M5 delta verifying** |

## Owner-gated items (explicitly excluded from autonomous execution)

1. **Live T4 confirmed pickup** into real Orca Chat, Paseo chat, or terminal sessions (fake-executable pipeline verified end to end; production routes stay disabled by default).
2. **Physical phone touch / keyboard check** on a real iOS/Android handset (390 px and 320 px Chromium + WebKit verified).
3. **Live external hosted publishing** (`share` stays disabled by default unless an authorized `PROOFSHEET_SHARE_API_URL` is set; fake-host create/private/replace/unpublish/timeout verified).
4. **Live private Tailscale route cutover** for Proofsheet (temporary route previously verified at `b1f249f` and torn down; Lavish route `:4487` preserved untouched).
5. **Global installation, managed self-upgrade, and workflow cutover from Lavish** (`update --check` is read-only; `setup hooks`/`setup plugin` require explicit `--target DIR --confirm HASH`).

---

## F1 · Artifacts (8 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F1.01 | **Pass** | Canonical workspace + path identity, stable review URL across aliases & revisions (`tests/cli.test.ts`, `tests/store.test.ts`, `tests/ingest.test.ts`). |
| F1.02 | **Pass** | Confined HTML asset snapshotting, nested CSS resolution without network, root-escape/symlink rejection, immutable prior revisions (`tests/ingest.test.ts`, `tests/browser/review.spec.ts`). |
| F1.03 | **Pass** | Explicit `data-lavish-live-reload-root` / `<meta name="lavish-live-reload" content="root">` opt-in, ignored directories, 100 ms / 900 ms adaptive debounce (`tests/m3-parity.test.ts`, `packages/host/src/ingest.ts`, `packages/host/src/index.ts`). |
| F1.04 | **Pass** | Title normalization strips controls, collapses whitespace, caps at 120 Unicode scalars (`tests/m3-parity.test.ts`, `packages/shell/src/outline.ts`, `packages/shell/src/App.tsx`). |
| F1.05 | **Pass (R1 packet)** | Structured `packet.changes` block summary with jump buttons and changed markers (`tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/content.tsx`). |
| F1.06 | **Pass** | Unified floating `Contents` outline, active section tracking, in-place change summary, history, revision preservation without silent switch mid-edit (`tests/browser/m3-d7-parity.spec.ts`, `tests/browser/review.spec.ts`). |
| F1.07 | **Pass** | Versioned `proofsheet.json` schema validation, typed blocks, structured error reporting, retention of last valid revision (`tests/contracts.test.ts`, `tests/ingest.test.ts`, `tests/store.test.ts`). |
| F1.08 | **Partial · Owner-gated** | Safe Markdown, 17 px / 1.55 typography, 640 px reading measure with 920 px wide figure breakout, zero overflow at 320–1440 px in Chromium & WebKit (`tests/browser/m3-d7-parity.spec.ts`, `d7-parity/run1/summary.json`). Dark mode tokens remain deferred pending visual review per S5; physical phone check is owner-gated. |

## F2 · Conversation (10 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F2.01 | **Pass** | Text and image-only messages, independent queued delivery, failed upload blocks only its message (`tests/attachment.test.ts`, `tests/drafts.test.ts`, `tests/browser/review.spec.ts`). |
| F2.02 | **Pass** | Queued item inspection, edit, update, revert, remove, target reveal, lock during send (`tests/drafts.test.ts`, `tests/browser/review.spec.ts`). |
| F2.03 | **Pass** | Ordered immutable batches, transcript paging, out-of-order reconnect & reload reconciliation (`tests/store.test.ts`, `tests/browser/review.spec.ts`, `tests/browser/m2-recovery.spec.ts`). |
| F2.04 | **Pass** | Safe Markdown rendering on agent replies only; reviewer text stays literal; `<script>` and `javascript:` links neutralized (`tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/content.tsx`, `packages/shell/src/outbox.tsx`). |
| F2.05 | **Pass** | Desktop rail resize handle (300–560 px), collapse/restore button with visible count badge (`localStorage` persisted), separate Questions and Notes tabs, unread badge (`tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/App.tsx`). |
| F2.06 | **Partial · Owner-gated** | Phone dock & expandable sheet at ≤ 760 px, 48 px vertical swipe gesture, `sessionStorage` open-state persistence, layered `Escape` focus restore to `#sheetBar` (`tests/browser/m2-recovery.spec.ts`, `tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/App.tsx`). Physical phone keyboard/safe-area check is owner-gated. |
| F2.07 | **Pass** | `Ctrl/Cmd+I` annotate toggle, `Ctrl/Cmd+Enter` queue shortcut, multiline `Enter`, `Escape` layering, IME `isComposing` guard (`packages/shell/src/App.tsx`, `packages/shell/src/rail.tsx`, `packages/shell/src/outbox.tsx`). |
| F2.08 | **Pass** | Separate host reachability, listener presence, and item-level `ack` / `reply` accounting; general reply closes nothing (`tests/store.test.ts`, `tests/cli.test.ts`, `tests/host.test.ts`, `tests/browser/review.spec.ts`). |
| F2.09 | **Pass** | IndexedDB persistence scoped by origin + `serviceId` + review + epoch; zero credentials in IndexedDB; clean tab re-pair recovery; replacement store isolation (`tests/browser/m2-recovery.spec.ts`, `packages/shell/src/db.ts`). |
| F2.10 | **Pass** | Durable client `batchId`, identical retry returns same receipt before stale check, changed payload under same ID rejected, atomic Send & End (`tests/store.test.ts`, `tests/drafts.test.ts`, `tests/browser/m2-recovery.spec.ts`, `tests/browser/review.spec.ts`). |

## F3 · Feedback (10 cases + Unicode boundary)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F3.01 | **Pass** | Explicit Annotate toggle (`Ctrl/Cmd+I`), non-activating preview click capture while Annotate is active (`tests/browser/review.spec.ts`, `packages/shell/src/preview.ts`). |
| F3.02 | **Pass** | Bounded element context (240 scalar cap), stable block/preview anchors, relative geometry (`tests/m3-parity.test.ts`, `tests/drafts.test.ts`, `packages/shell/src/preview.ts`). |
| F3.03 | **Pass** | Text selection range anchors (Unicode scalar offsets + 60-scalar before/after context, chrome excluded), target-changed preservation (`tests/browser/review.spec.ts`, `packages/shell/src/content.tsx`). |
| F3.04 | **Pass** | Table cell targeting and Mermaid/board node targeting (`packages/shell/src/content.tsx`, `packages/shell/src/Board.tsx`). |
| F3.05 | **Pass** | Parent-layer composer, queue, and controls stay interactive above open native `<dialog>.showModal()` inside isolated preview (`tests/browser/review.spec.ts`). |
| F3.06 | **Pass** | Explicit parent-layer `.region-overlay` pixel-region pin fallback for opaque/uncooperative previews + screenshot attachment (`tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/App.tsx`). |
| F3.07 | **Pass** | Overflow menu `⋯` copies DOM outline (depth 6, 80 scalar cap, excludes review UI), review ID, and resume message, and reloads (`tests/m3-parity.test.ts`, `tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/outline.ts`). |
| F3.08 | **Pass** | PNG/JPEG/WebP magic-byte validation, paste/drop/picker, thumbnail/remove/retry, spoofed MIME rejection (`tests/attachment.test.ts`, `tests/browser/review.spec.ts`). |
| F3.09 | **Pass** | 10 MiB per image, 4 images per item, 25 MiB combined, 30/min staging rate window progress on retry, atomic batch refusal on missing/over-limit files (`tests/attachment.test.ts`). |
| F3.10 | **Pass** | Content-addressed blob store with digest verification, expiry/cleanup guards protecting pending and cross-review blobs (`tests/attachment.test.ts`, `tests/m4-tools.test.ts`, `packages/host/src/objects.ts`). |
| Unicode | **Pass** | Audited `0.1.101` emoji boundary across 80, 240, and 4,000 scalar boundaries never splits UTF-16 surrogate pairs (`tests/m3-parity.test.ts`, `packages/shell/src/outline.ts`). |

## F4 · Questions (8 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F4.01 | **Pass** | Stable question IDs, prompts, reasons, context links, recommendations without preselection, single/multiple/text/dispositions/approval schema validation (`tests/contracts.test.ts`, `tests/m3-parity.test.ts`, `tests/drafts.test.ts`). |
| F4.02 | **Pass** | Custom answers, optional notes and attachments on every question type; comment/clarify/defer keep required choices open (`tests/m3-parity.test.ts`, `tests/drafts.test.ts`). |
| F4.03 | **Pass** | Semantic-hash change detection across revisions preserves stale drafts while requiring reconfirmation (`tests/store.test.ts`, `tests/drafts.test.ts`). |
| F4.04 | **Pass** | Stable keyed queue replacement preserves notes, flags edited queued items until updated or reverted, prevents stale sends (`tests/drafts.test.ts`, `tests/browser/review.spec.ts`). |
| F4.05 | **Pass** | Credential-free sandboxed iframe (`allow-scripts` only), generation + MessagePort validation, 16 KiB ceiling, parent-only commit (`tests/drafts.test.ts`, `packages/shell/src/preview.ts`). |
| F4.06 | **Pass** | Offline portable export includes standalone summary copy with `navigator.clipboard` + `execCommand('copy')` fallback (`tests/portable.test.ts`, `packages/cli/src/portable.ts`). |
| F4.07 | **Pass** | Q7 end-to-end sequence: queue, edit three → five, modal annotation, lost-reply retry, listener ack, single-item reply, revision update (`tests/browser/review.spec.ts`, `tests/store.test.ts`). |
| F4.08 | **Pass** | Separate explicit approval bound to exact scope, revision, and digest; blocks on missing required answers, dirty edits, blockers, or revision race inside write transaction (`tests/store.test.ts`, `tests/drafts.test.ts`, `tests/browser/m3-d7-parity.spec.ts`). |

## F5 · Diagnostics (8 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F5.01 | **Pass** | Source heuristic flags bare HTML missing page background on open & export; ignores pages with background style or stylesheet link (`tests/m4-tools.test.ts`, `packages/host/src/ingest.ts`, `packages/cli/src/portable.ts`). |
| F5.02 | **Pass** | First-check modal gate with `Show anyway`, `?gate=0` bypass, and 12 s boot guard (`packages/shell/src/diagnostics.tsx`). |
| F5.03 | **Pass** | Waits for fonts, images, and finite animations (180 ms settle, 2 s wait, 4 s motion, 120 ms two-sample stability) (`packages/shell/src/diagnostics.tsx`). |
| F5.04 | **Pass** | Detects page overflow, unreachable elements, clipped controls/text, and overlapping text while excluding ellipsis, line-clamp, `.vh`, and local scrollers (`packages/shell/src/diagnostics.tsx`). |
| F5.05 | **Pass (S5 contract)** | Viewport-class fingerprinting (`mobile ≤ 640`, `compact ≤ 1024`, `desktop > 1024`), one record per class without advancing approval version (`tests/diagnostics.test.ts`). S5 omits `LAVISH_AXI_DIAGNOSTIC_VIEWPORTS` / `obsolete` state by design. |
| F5.06 | **Pass** | Inbox hides at zero; shows severity, viewport, rule, target, last revision, Show reveal, and 1-revision dismissal (`tests/diagnostics.test.ts`, `packages/shell/src/diagnostics.tsx`). |
| F5.07 | **Pass** | No default selection; 50 issues per request with explicit remainder notice, 200 tracked cap, 20 history entries (`tests/diagnostics.test.ts`, `packages/shell/src/diagnostics.tsx`). |
| F5.08 | **Pass** | Queued defects surviving revision become `recurring`; incomplete checks clear nothing; resolution requires absence on a complete newer pass in the same viewport class (`tests/diagnostics.test.ts`). |

## F6 · Whiteboards (8 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F6.01 | **Pass** | Mermaid flowchart/sequence/class/ER/state convert to Excalidraw shapes; other diagram types render via image fallback; plain SVGs stay unchanged (`tests/boards.test.ts`, `packages/shell/src/board/convert.ts`). |
| F6.02 | **Pass** | Click-to-edit unlock, inline + fullscreen editor sync, reload flush & latest acknowledged state persistence (`tests/boards.test.ts`, `tests/browser/review.spec.ts`, `packages/shell/src/Board.tsx`). |
| F6.03 | **Pass** | Serialized per-board saves, strict scene sanitization rejecting executable/external content, 20 MiB scene limit (`tests/boards.test.ts`, `packages/host/src/boards/scene.ts`). |
| F6.04 | **Pass** | Changed Mermaid regenerates untouched scenes automatically and presents keep/reconvert conflict choice on edited scenes (`tests/boards.test.ts`, `packages/shell/src/board/model.ts`). |
| F6.05 | **Pass** | Local `.excalidrawlib` loading under `excalidraw-libraries` with 10 MiB / 25 MiB / 5,000-item caps, skip reporting, and authorized host `GET /v1/reviews/{review}/libraries` endpoint declared in `docs/tech/http.openapi.json` (`tests/boards.test.ts`, `tests/contracts.test.ts`, `tests/m4-tools.test.ts`). |
| F6.06 | **Pass** | `libraries` CLI command with case-insensitive multi-term `--search`, `--library` filter, and 50-match cap with remainder (`tests/boards.test.ts`, `packages/cli/src/main.ts`). |
| F6.07 | **Pass** | `%% lavish-icon <node-id> <library-id>/<item name>` directive parser and icon application in board converter while preserving plain Mermaid source on export (`tests/m4-tools.test.ts`, `packages/host/src/boards/libraries.ts`, `packages/shell/src/board/convert.ts`). |
| F6.08 | **Pass** | Queuing board feedback pins the saved scene version and generates bounded summary (≤ 50 lines × 300 chars) (`tests/boards.test.ts`, `tests/browser/review.spec.ts`). |

## F7 · Session tools (15 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F7.01 | **Pass** | Bare CLI listing, `open` accepting packets and HTML/HTM case-insensitively, typed validation/not-found errors (`tests/cli.test.ts`, `tests/ingest.test.ts`). |
| F7.02 | **Pass** | `--no-open`, `PROOFSHEET_NO_OPEN=1`, isolated `PROOFSHEET_HOME` state directory (`tests/cli.test.ts`, `tests/m4-tools.test.ts`). |
| F7.03 | **Pass** | Explicit HTML root-watch opt-in and 100 ms / 900 ms adaptive debounce (`tests/m3-parity.test.ts`, `packages/host/src/index.ts`). |
| F7.04 | **Pass** | Overflow menu `⋯` Copy review ID / DOM outline / resume message and Reload (`tests/browser/m3-d7-parity.spec.ts`, `packages/shell/src/outline.ts`). |
| F7.05 | **Pass** | Foreground `poll` with bounded timeout, disconnect grace, and resumable state (`tests/cli.test.ts`, `tests/store.test.ts`, `tests/m2-recovery.test.ts`). |
| F7.06 | **Pass** | `poll --owner` rejects reserved `'none'`; competing listener gets active error; `--takeover` displaces cleanly (`tests/cli.test.ts`, `tests/m4-tools.test.ts`, `tests/m2-recovery.test.ts`). |
| F7.07 | **Pass** | `reply` with `--agent-reply` or `--input FILE|-`, stdin support, idempotent operation retry (`tests/cli.test.ts`, `tests/browser/review.spec.ts`). |
| F7.08 | **Pass (R1 split)** | Separate `resume`, `ack`, and item-level `reply` dispositions; crash before/after `ack` recovers exact unfinished items (`tests/m2-recovery.test.ts`, `tests/store.test.ts`). |
| F7.09 | **Pass** | `end` (agent vs owner), standalone `reopen` / `open --reopen`, terminal feedback recovery without reopening (`tests/store.test.ts`, `tests/m4-tools.test.ts`). |
| F7.10 | **Pass** | Foreground `server --port N`, auto-start on `open`/`resume`, private instance lock (`tests/cli.test.ts`, `packages/cli/src/service.ts`). |
| F7.11 | **Pass** | `stop`, idle auto-shutdown, `PROOFSHEET_IDLE_TIMEOUT_MS=0|off` disables idle expiry (`tests/cli.test.ts`, `tests/m4-tools.test.ts`). |
| F7.12 | **Pass (owner-gated apply)** | Read-only `update --check` reports version with `telemetry: false`; live self-upgrade stays owner-gated and fails closed (`tests/m4-tools.test.ts`). |
| F7.13 | **Pass** | Single locked instance per state root, stale PID recovery, preserves foreign occupants (`tests/cli.test.ts`, `packages/cli/src/service.ts`). |
| F7.14 | **Pass (temp route proved; permanent route in M7a)** | Loopback-only default bind (`127.0.0.1`), `PROOFSHEET_PUBLIC_URL` bare `https://` validation (`tests/cli.test.ts`, `tests/host.test.ts`), and M5 live dedicated Tailscale Serve `:4488` proof with Chromium dropped-send + restart receipt recovery, WebKit 390×844 zero-overflow load, Lavish `:4487` preservation, and verified teardown (`m5-live-proof/report.json`). Permanent Mac mini route moves to M7a. |
| F7.15 | **Pass (R1 tightened)** | Exact `Host`, `Origin`, and scoped bearer/request-token enforcement; `PROOFSHEET_ALLOWED_HOSTS` accepts space-separated exact hosts and rejects wildcards (`tests/host.test.ts`, `tests/m4-tools.test.ts`). |

## F8 · Distribution (11 cases)

| ID | Status | Evidence / Notes |
| --- | --- | --- |
| F8.01 | **Partial · Owner-gated** | Node `26.15.x` checkout + `skills/proofsheet/SKILL.md` + `playbooks/v1/*` self-contained without global edits. Global installation / cutover is owner-gated. |
| F8.02 | **Pass (R1 zero telemetry)** | `--help` omits live listings, `--version`/`-v`/`-V` exit early without creating state, zero external telemetry (`tests/cli.test.ts`, `tests/m4-tools.test.ts`). |
| F8.03 | **Pass** | `design` renderer contract + `playbook [id]` listing and serving all 8 playbooks (`plan`, `comparison`, `explanation`, `diagram`, `table`, `code`, `slides`, `input`) (`tests/m4-tools.test.ts`). |
| F8.04 | **Pass (scoped)** | `setup hooks` previews, applies (`--confirm HASH`), and undoes (`--undo`) scoped hook entries for Claude Code, Codex, OpenCode, and Copilot CLI under explicit `--target DIR`, preserving unrelated hooks (`tests/m4-tools.test.ts`). |
| F8.05 | **Pass (scoped)** | `setup plugin` previews, applies (`--confirm HASH`), and undoes (`--undo`) scoped registrations for VS Code, Cursor, and Copilot under explicit `--target DIR` (`tests/m4-tools.test.ts`). |
| F8.06 | **Pass** | `export --out PATH -- SOURCE` previews and confirms offline snapshot, strips private conversation/credentials, flags background heuristic, discloses external links (`tests/portable.test.ts`, `tests/m4-tools.test.ts`). |
| F8.07 | **Partial · Owner-gated** | `share` disabled by default; with fake `PROOFSHEET_SHARE_API_URL`, previews and confirms `POST /v1/sites`, storing the update key privately under `PROOFSHEET_HOME/share-credentials/` (`0600`) and returning URL, site ID, and local `credentialHandle` without printing raw keys or exposing the live inbox (`tests/m4-tools.test.ts`). Live external hosting is owner-gated. |
| F8.08 | **Partial · Owner-gated** | `--private` and `--password-file` validated on fake host; blank/conflicting password modes rejected before network (`tests/m4-tools.test.ts`). Live external check is owner-gated. |
| F8.09 | **Partial · Owner-gated** | `share --site ID --credential HANDLE` (or `--update-key-file FILE`) performs `PUT /v1/sites/{id}`, preserves protection by default or rotates password (`--rotate-password`), rejects URL-as-ID, cross-site credentials, and creation tokens (`tests/m4-tools.test.ts`). |
| F8.10 | **Partial · Owner-gated** | `share --unpublish --site ID --credential HANDLE` (or `--update-key-file FILE`) replaces with randomly locked placeholder, rejects file/password flags (`tests/m4-tools.test.ts`). |
| F8.11 | **Partial · Owner-gated** | 30 s publish timeout, explicit refusal (401/422) vs incomplete-key vs uncertain-delivery guidance; never silently retries creation (`tests/m4-tools.test.ts`). |

## M2–M5 Maintenance, backup/rollback, and T4 pickup

| Capability | Status | Evidence |
| --- | --- | --- |
| M2b/M2c crash & cursor recovery | **Pass** | 26 h return, 299,999 / 300,000 ms grant deadlines, 12 h session, HTTP 410 cursor resnapshot, real `SIGKILL` crash windows, takeover (`tests/m2-recovery.test.ts`). |
| M2b browser F01 & parking | **Pass** | Dropped send recovery, clean tab re-pair, zero credentials in IndexedDB, replacement store isolation, hidden tab SSE/HTTP parking (`tests/browser/m2-recovery.spec.ts`). |
| M2e T4 fake-executable & real Orca CLI inspect | **Pass (live send in M7b)** | Bounded local-executable adapters for Orca, Paseo, terminal mailbox, and `nextTurn` + CLI `pickup --input -`; live read-only `/Applications/Orca.app/Contents/Resources/bin/orca agent show` inspection verified (`m5-live-proof/report.json`), with fixture-based `agent send` envelope and uncertainty normalization verified in `tests/m2-recovery.test.ts` and `tests/m5-workflow.test.ts`. Live send stays disabled by default until M7b disposable live test; `paseo` CLI is not installed on this host. |
| M4c / M5 safe remove, backup & live rollback rehearsal | **Pass** | Preview/confirm `remove` with closed/listener/open-item guards and cross-review blob GC; consistent `VACUUM INTO` `backup`; verified `restore` with `integrity_check`, `foreign_key_check`, `--rotate-identity`, tamper rejection, and compiled-CLI multi-doc end-to-end rollback rehearsal (`tests/m4-tools.test.ts`, `tests/m5-workflow.test.ts`). |
