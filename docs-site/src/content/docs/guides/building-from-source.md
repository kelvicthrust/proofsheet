---
title: Building from Source
description: Build Proofsheet from a repository checkout with Node 26.15 and pnpm, run the bundled field-guide example, and exercise the manual CLI loop and test suites.
---

Most users should install the `/proofsheet` agent skill as shown in the [Quickstart](../quickstart/) and let `npx -y proofsheet-cli` handle the CLI automatically. Use this guide if you are contributing to Proofsheet, verifying a pre-release checkout, or running the manual CLI loop locally.

## Prerequisites

- **Node.js `26.15.x`** (`>=26.15 <27`)
- **pnpm `10.34.10`**
- Local loopback (`127.0.0.1`) and Unix domain socket access

## 1. Install and build from a checkout

From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
```

`pnpm build` generates JSON Schema validators, compiles the TypeScript CLI, host, and contract packages, and bundles the Vite browser shell into `dist/`.

## 2. Validate and open the bundled field-guide example

Use a short, isolated `PROOFSHEET_HOME` to keep test state separate from `~/.proofsheet` (staying within OS Unix socket path limits):

```sh
export PROOFSHEET_HOME="/tmp/proofsheet-quickstart"
node dist/cli/src/index.js validate -- examples/field-guide/proofsheet.json
node dist/cli/src/index.js open --no-open -- examples/field-guide/proofsheet.json

# Optional: use the short name in this shell
alias proofsheet="node $PWD/dist/cli/src/index.js"
```

Open the printed five-minute single-use URL in your browser to try the bundled field-guide example (`Q7` blocking question, comparison table, approval scope, and interactive native `<dialog>` preview).

## 3. Manual CLI pickup, revise, and reply walkthrough

Replace `ID`, `HANDLE`, and `ITEM:VERSION` with values printed by `open` and `resume`:

```sh
# Inspect status without claiming a lease
node dist/cli/src/index.js status --review ID --json

# Claim a listener lease and list open items
node dist/cli/src/index.js resume --review ID --claim --owner local-agent --json

# Acknowledge items before applying changes
node dist/cli/src/index.js ack --handle HANDLE --item ITEM:VERSION --json
# Repeat --item for each received item. Save the new versions returned by ack.

# Optional for authorized edits only. Change the packet first, then validate and revise.
# node dist/cli/src/index.js validate -- examples/field-guide/proofsheet.json
# node dist/cli/src/index.js revise --base 1 --handle HANDLE -- examples/field-guide/proofsheet.json

# Prepare reply.json as shown below, then send structured outcomes
node dist/cli/src/index.js reply --handle HANDLE --input reply.json
node dist/cli/src/index.js release --handle HANDLE
```

Use one entry per item in `reply.json`, substituting the actual IDs and numeric versions returned by `ack`. A general `--agent-reply` leaves items open. For `applied`, include the actual published `revision`. Renew with `node dist/cli/src/index.js renew --handle HANDLE` before the 45-second lease expires, or reclaim with `resume --claim` after expiry.

```json
{
  "text": "Thanks for reviewing the policy and dialog. This walkthrough leaves the example unchanged.",
  "items": [
    { "id": "ANSWER_ID", "version": 2, "outcome": "answered" },
    { "id": "COMMENT_ID", "version": 2, "outcome": "answered" }
  ]
}
```

Stop the local service cleanly without removing stored reviews:

```sh
node dist/cli/src/index.js stop
```

## 4. Verification & packaging checks

```sh
pnpm typecheck       # Generate validators + strict TypeScript check
pnpm lint            # ESLint across packages, tests, and scripts
pnpm format:check    # Prettier verification
pnpm build           # Compile CLI, host, contracts, and Vite browser shell
pnpm test            # Full Node test suite (requires loopback & Unix sockets)
npm pack --dry-run   # Inspect the published proofsheet-cli tarball contents
```

For browser tests (Chromium and WebKit):

```sh
pnpm exec playwright install chromium webkit
pnpm test:browser
```

Always use disposable temporary `PROOFSHEET_HOME` directories for automated tests and never point tests at live review state.
