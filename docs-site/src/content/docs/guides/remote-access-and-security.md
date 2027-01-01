---
title: Remote Access & Security
description: Loopback-first defaults, private Tailscale HTTPS configuration, 30-minute single-use sign-in links, and Proofsheet's host security boundaries.
---

Proofsheet is built for **one reviewer on one host** (including private remote access from a laptop or phone over your tailnet). It intentionally avoids multi-tenant accounts, public internet listeners, and cloud sync.

## Loopback by default

The local service always binds exclusively to `127.0.0.1` (`server --port N` or auto-started by `open` / `resume`). All state files, SQLite databases, Unix sockets, blobs, and share credential handles are created with owner-only permissions (`0700` / `0600`, `umask 0o077`).

## Configuring private remote HTTPS (Tailscale Serve)

To review from another device on your private tailnet (such as a phone reviewing work on a remote workstation):

1. Start Proofsheet on a dedicated local loopback port (for example `127.0.0.1:4488`).
2. Expose that loopback port exclusively over **private tailnet-only HTTPS** (such as `tailscale serve`, never Tailscale Funnel or a public reverse proxy).
3. Configure Proofsheet with the verified HTTPS origin before starting the service:

```sh
export PROOFSHEET_PUBLIC_URL="https://workstation.tailnet.example:4488"
export PROOFSHEET_ALLOWED_HOSTS="workstation.tailnet.example"
npx -y proofsheet-cli server --port 4488
```

Important safeguards:

- `PROOFSHEET_PUBLIC_URL` and `PROOFSHEET_ALLOWED_HOSTS` **never create or verify a tunnel** — they only tell the service which verified private HTTPS origin to emit in sign-in links and accept in `Host` / `Origin` checks.
- `PROOFSHEET_ALLOWED_HOSTS` accepts space-separated **exact hostnames only**; wildcards (`*`) are rejected.
- Never reuse a port already bound by another service.

## Authentication & session lifecycle

| Mechanism | Guarantee |
| --- | --- |
| **Sign-in link (`#grant=...`)** | Works **once** and expires **30 minutes** after issuance. Issuing a fresh link via `link --review ID` revokes unused older links for that review. |
| **Remembered sign-in** | The browser that used the link remembers the sign-in for that review, so the old link or the plain address works after you close every tab. It ends 12 hours after the link was used, and reopening never extends it. It is stored for the exact address and port, never in a cookie, and sandboxed prototypes can't read it. Anyone using that browser profile can open the review until then. To remove it sooner, clear the site's data. |
| **Session exchange** | `POST /v1/reviews/{review}/exchange` trades the 30-minute single-use grant for a **12-hour** review-scoped bearer session and CSRF `X-Proofsheet-Request` token. After 12 hours, ask your agent for a fresh link; drafts and receipts stay intact. |
| **Origin & CSRF checks** | All writes require the exact `Origin`. Exchange uses the grant alone for authentication. Subsequent writes require `Authorization` and `X-Proofsheet-Request`. |
| **Transcript hygiene** | Sign-in fragments (`#grant=...`), bearer tokens, listener handles, and share update keys are never logged or embedded in offline exports. |

## Fail-closed optional surfaces

Three higher-risk capabilities are implemented behind strict boundaries and remain **disabled by default**:

- **Live confirmed pickup (`pickup`):** Disabled by default until explicitly enabled on the host via `proofsheet setup pickup --harness <orca|paseo|mailbox|nextTurn|custom> --confirm <hash>` (writing an owner-only `0600` `PROOFSHEET_HOME/pickup.json` with verified absolute, non-writable binaries). Agents can inspect the active environment read-only via `proofsheet setup pickup --detect --json` (never printing session IDs or tokens) to offer one-time setup when a supported harness is detected, without enabling pickup silently. Never launches a shell or types into raw PTYs; sends only a fixed resume message targeting the verified original conversation, and falls back cleanly to **Copy resume message** if the destination is unavailable or drifted.
- **External hosted sharing (`share`):** Disabled unless an authorized `PROOFSHEET_SHARE_API_URL` is configured. Site update keys are stored locally under `PROOFSHEET_HOME/share-credentials/` as opaque credential handles (`0600`) rather than printed to stdout.
- **Updates (`update`):** `update --check` is strictly read-only (no network telemetry or self-modification).
