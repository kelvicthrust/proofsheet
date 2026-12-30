---
title: Recovery & Operations
description: Durable browser drafts, receipt recovery, lease fencing, backup and restore, offline export, and zero-overhead parked reviews.
---

Proofsheet is engineered so a closed tab, dropped Wi-Fi connection, server restart, or dead agent process never loses reviewer work. Durability starts at **Send**, when the host commits the batch to SQLite before returning a receipt.

<figure class="ps-diagram-frame">
  <img class="ps-diagram-light" src="../../diagrams/receipt-recovery.svg" alt="Idempotent receipt retry and overnight SQLite recovery sequence diagram" width="960" height="540" />
  <img class="ps-diagram-dark" src="../../diagrams/receipt-recovery-dark.svg" alt="Idempotent receipt retry and overnight SQLite recovery sequence diagram" width="960" height="540" />
  <figcaption class="ps-diagram-caption">If a connection drops after commit, the browser can recover the original SQLite receipt using the saved <code>batchId</code> without duplicating items.</figcaption>
</figure>

## What survives every failure

| Failure event | Recovery guarantee |
| --- | --- |
| **Browser tab closes or network drops mid-edit** | Unsent drafts, notes, and the Outbox queue persist in IndexedDB keyed by origin, review, and revision. |
| **Response lost after clicking Send** | The browser saves a randomly generated `batchId` with the frozen batch before sending. On retry it checks for a receipt first and reuses the same ID and body if it needs to resend. |
| **Agent exited or absent when you submit** | The host commits the batch to SQLite immediately and displays *Saved on host · waiting for agent*, plus a copyable resume message. When live pickup is configured (`setup pickup`), Outbox can automatically notify the verified original Orca Chat, Orca terminal mailbox, Paseo chat, or custom harness adapter on Send (never interrupting a running turn). |
| **Agent crashes after reading items** | `poll` and `resume` read without deleting. Unacknowledged items redeliver on the next `resume --claim`; acknowledged items stay visible until addressed via `reply`. |
| **Competing agent or stale tab** | Leases fence write operations (`claim`, `renew`, `release`, explicit `--takeover`). Optimistic version checks reject stale edits and show conflicts explicitly. |
| **Ending a review** | **End review…** closes the review epoch after confirmation without losing unsent drafts on this device (the HTTP batch API also supports atomic `end: true` closure). Reopening requires explicit `reopen` (new epoch). |

## Parked resource budget

One shared Node + SQLite host manages all parked reviews for a state root:

- **No per-review watchers, workers, or parked network traffic.**
- **No parked model requests or polling loops.**
- Set `PROOFSHEET_IDLE_TIMEOUT_MS=0` (or `off`) when keeping the host resident for long-lived tailnet access.

## Upgrading the local host

When a newer `proofsheet-cli` runs a command that can start the service, such as `open` or `resume`, against an older running host daemon (`cliVersion > serviceVersion`) and no review currently has an active listener, the CLI automatically stops the stale daemon and starts the updated version on the same port and saved `PROOFSHEET_PUBLIC_URL` without losing SQLite reviews, receipts, or browser IndexedDB drafts. Set `PROOFSHEET_NO_AUTO_RESTART=1` to opt out.

If another conversation holds an active listener, auto-restart is skipped so that turn is not interrupted. Use read-only `update --check` to inspect `cliVersion` vs `serviceVersion`, and run `stop` when ready:

```sh
npx skills update proofsheet
npx -y proofsheet-cli@latest update --check
npx -y proofsheet-cli@latest stop
```

If you installed `proofsheet-cli` globally, upgrade it with `npm install -g proofsheet-cli@latest`.

## Backup, verified restore & rollback

Create a consistent point-in-time snapshot (SQLite `VACUUM INTO`, verified blobs, and SHA-256 `manifest.json`) outside the active state root:

```sh
npx -y proofsheet-cli backup --out /path/to/backup-dir
```

Restore uses a two-step preview-then-confirm flow (`--rotate-identity` issues a fresh `serviceId` so restored instances never collide with old leases):

```sh
# 1. Verify digests, SQLite integrity, and foreign keys (prints confirmation hash)
npx -y proofsheet-cli restore --from /path/to/backup-dir --to /path/to/new-home --rotate-identity

# 2. Apply the verified restore
npx -y proofsheet-cli restore --from /path/to/backup-dir --to /path/to/new-home --rotate-identity --confirm HASH
```

## Cleanup & offline export

- **Remove closed reviews:** `remove --review ID` previews deletion and requires `--confirm HASH`. It refuses to delete open reviews, active listeners, or reviews with open items, and reclaims unreferenced blobs automatically.
- **Offline HTML export:** `export --out snapshot.html -- SOURCE` previews scope and writes a standalone offline snapshot with `--confirm HASH`, stripping private conversations, grants, and credentials.
- **Reopen a closed review:** `reopen -- SOURCE` (or `open --reopen -- SOURCE`) opens a new epoch while preserving earlier epoch history.
