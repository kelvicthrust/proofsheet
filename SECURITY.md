# Security Policy

## Trust model

Proofsheet is designed for **one reviewer and local agent workflows on one host**:

- **Loopback by default**: The local HTTP server binds to `127.0.0.1` only. Remote access requires a separately configured and verified private HTTPS route (such as tailnet-only Tailscale Serve) with explicit `PROOFSHEET_PUBLIC_URL` and optional exact-host `PROOFSHEET_ALLOWED_HOSTS` (wildcards are rejected).
- **Single-use, short-lived sign-in links**: Every review link contains a fragment capability that works once and expires after 30 minutes. Exchanging a link issues a review-scoped bearer token and CSRF request token. The browser remembers a verified sign-in for that review in `localStorage`, which belongs to the exact address and port, so the review reopens after its tabs are closed. It expires 12 hours after the link was used, and reopening never extends it. Anyone using that browser profile can open the review until then. Clearing the site's data removes it sooner. Never log or share sign-in URLs, bearer tokens, or listener handles.
- **Sandboxed preview origin**: Imported HTML previews and prototypes render inside a sandboxed, opaque preview origin with no access to owner credentials, host state, or the parent annotation shell.
- **Strict file boundaries**: The service serves only declared review assets, resolves paths at read time, and rejects escapes outside the declared source root.
- **Private state on disk**: The local SQLite database, blobs, sockets, and share credential handles are created with owner-only permissions (`0700` / `0600`, `umask 0o077`).
- **Fail-closed optional integrations**: Live confirmed pickup (`pickup`), external hosted sharing (`share`), and managed self-updates (`update`) remain disabled by default unless explicitly configured and confirmed.

## Reporting a vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

If you discover a security issue in Proofsheet, report it privately through GitHub Security Advisories on this repository (or directly to the repository owner while the repository is private). Include:

1. A description of the affected component and boundary (CLI, host HTTP/IPC, preview sandbox, SQLite store, or pickup/share adapter).
2. Minimal reproduction steps or proof-of-concept input.
3. Any relevant environment details (OS, Node version, browser engine).

We will acknowledge receipt and coordinate a fix before any public disclosure.
