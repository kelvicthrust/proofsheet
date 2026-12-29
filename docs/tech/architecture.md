# Architecture · S5 proposal

[System boundary and decisions](../../TECH.md) · [Interfaces](interfaces.md) · [Data](data.md) · [Checks](quality.md)

## Runtime and tradeoffs

The application is a local review service with a bundled browser client and a thin CLI. One package supplies `proofsheet`, the renderer, shared types, validators, skill and eight playbooks. The host stores state outside the checkout. Reviews survive edits to the working tree.

| Target | Proposed compatibility line | Why this boundary |
| --- | --- | --- |
| Runtime | Node 26.15.x, strict TypeScript 6, pnpm 10, ESM | One JS runtime for CLI and service. Bundle the client at build time. Do not require an agent or a dev server at review time. |
| UI | React 19.2, React Router 7 in library mode, Vite 8, plain CSS variables | Client rendering fits local documents, nested history and offline drafts. Server rendering would add a second rendering path. |
| Contracts | JSON Schema 2020-12, Ajv 8 using its 2020 class, generated TypeScript types | A single schema drives author validation and host checks. Compile validators at build time. Never compile user-provided schemas. |
| Persistence | Built-in Node SQLite, local filesystem, IndexedDB on the reviewing device | Transactions and unique constraints replace a host broker. Flat JSON rewriting would require a separate crash and concurrency protocol. |
| Quality | Node test runner, Playwright Test 1.x, ESLint 10, Prettier 3 | Browser actions, process faults and durable state serve different checks. Use real SQLite and a temporary data root for integration. |

**Evidence.** The Mac mini reports Node 26.15.0, SQLite 3.54.1 and the built-in Database and backup exports. Reviewed the [Node API](https://nodejs.org/api/sqlite.html), [SQLite WAL](https://sqlite.org/wal.html), [Vite runtime requirements](https://vite.dev/blog/announcing-vite8), [React versions](https://react.dev/versions), [React Router](https://reactrouter.com/upgrading/v6) and [Ajv dialect](https://ajv.js.org/json-schema.html). These are target lines. M2 must resolve supported patches, peer ranges and engine compatibility in an isolated install, run the checks and commit a frozen lockfile before adopting them. The supported OS for the first host is macOS, including the Mac mini. The portable CLI should also pass the same Unix socket tests on Linux before claiming support there. Mobile is a browser target.

## Proposed source tree

```text
packages/
  contracts/     schemas, normalization, domain reducers and error catalog
  host/          local supervisor, HTTP and Unix socket transports
    store/       writer, migrations, snapshots and recovery
    review/      validation, commands, subscriptions and lease fencing
  cli/           arguments, discovery, local client and human or JSON output
  shell/         D7 review application, typed blocks, queue and accessibility
  preview/       credential-free loader, target bridge, legacy adapter
  tools/         layout analysis, scene adapters and export
skills/proofsheet/  SKILL.md, versioned playbooks, examples and recovery
tests/              browser, integration, faults and parity suites
```

These paths are proposed. Today's [approved source](../../prototype/directions/floating.html) is evidence. No product packages exist yet. Modules consume contracts, never provider configuration or another product’s private files. The shell has no database handle. CLI paths are resolved on the local side. Only the host serializes mutations. Keep one OS process and one dedicated SQLite worker thread. Move image parsing and diagram conversion into bounded jobs so rendering or conversion cannot monopolize the writer.

## Processes and access

1. Resolve the physical workspace and source. The CLI discovers the local service through a private state root and authenticates its instance before reuse. Start lazily on `open` or `resume`. The supervisor owns the socket, loopback listener and announced origins. Host lifecycle follows T1. One shared process owns durable storage. It never launches an agent automatically.
2. The CLI issues an access link to the owner. The shell exchanges the secret on the exact review origin. Authenticate subsequent requests with the tab credential. Verify the service ID, review and epoch in the authoritative snapshot before restoring local work. Grant and expiry rules live in [Interfaces](interfaces.md). A remote reviewer reaches only the shell HTTP listener through [Tailscale Serve](https://tailscale.com/kb/1312/serve). The harness verifies the project, revision and served instance. The local command socket is never proxied.
3. Serve a static shell for stable routes. Bundle assets locally. No third-party scripts, trackers, service worker or direct model calls. Use authenticated fetch for API and streaming. Maintain a single authoritative client snapshot per review. The router holds document, revision and selection, IndexedDB holds unsent work, React holds transient focus and open panels. A fresh snapshot always wins over an event hint.
4. The sandbox receives only a copy of declared artifact bytes. The host bundles declared local resources before path redaction. Render the resulting bytes in an opaque sandbox with scripts allowed, no same-origin grant, no popups or top navigation. The trusted shell owns focus and mutations. The helper is untrusted even when injected by Proofsheet. See [Components](components.md).

## Idle lifecycle

Persist a review until explicitly ended. Keep one event-driven service while any review is open. An idle review is a database record, with no model, child process, loaded packet, active watcher or timer dedicated to it. Release decoded images, rendered snapshots, previews and subscribers on last detach. Evict inactive caches under a shared bounded budget. Use one host-level deadline for due maintenance, without walking the review list periodically. Run bounded expiry cleanup on demand or when the next object expires.

A visible active shell subscribes to live changes. Hide or park it according to [browser transport](interfaces.md). Suspend preview execution on park, preserving draft anchors and the last safe view. Resume from the authoritative snapshot and revalidate watched dependencies once before reinstalling active watchers. The last committed revision remains readable if the source has since vanished. Unsaved state inside arbitrary third-party preview code may need to be recreated.

One local source adapter owns each review epoch. Pick it from verified conversation identity at handoff. The orchestrator of the conversation determines its type. An Orca terminal running a chat CLI is a terminal source. An agent inside a Paseo chat belongs to that Paseo conversation. If the harness cannot distinguish the two, require local disambiguation before binding. Never infer a destination from the foreground application.

The service stores the binding and exposes only an opaque handle, source type, safe label and delivery method to the authenticated reviewer. On confirmation the selected adapter can queue the fixed pickup message or store a ticket for the same terminal agent’s next turn. No background subscriber is required. Existing leases and item acknowledgements remain authoritative.

## Journey traces

| Action | Component and state owner | Processing and visible result |
| --- | --- | --- |
| Open or revise | CLI → ingest → review writer | Validate [packet](packet.schema.json), snapshot assets, check base revision, then switch the head. On error keep serving the previous version and return the exact failing pointer. |
| Answer and annotate | Question editor or parent composer → draft reducer | Validate locally, persist one keyed edit in IndexedDB. A modal stays interactive after Annotate is turned off. The agent sees nothing yet. |
| Send | Outbox → local pending store → HTTP → writer | Freeze selected items including the optional message. The receipt replaces only the sent draft versions. On ambiguity retain the snapshot. Verify identity, query its receipt and retry identically only in the same open epoch. |
| Late return | Parked page → verified state → saved receipt | Refresh access if necessary. Send while the listener is absent. Copy the pickup message or confirm pickup in the original conversation. |
| Reconnect | CLI resume → IPC → listener lease | Read unacknowledged and unfinished items. Acknowledge by ID and reply with dispositions. A gap triggers a single consistent snapshot with answer values, outstanding items and the read position. Continue from its cursor. |
| Approve | Owner confirmation → HTTP → writer | Validate exact scope, prerequisites and head inside the same transaction as the approval record. The review stays open. |
| Close | Send & End → same submission path | Commit the final batch and terminal event together. Recovery can drain final work without granting a new review epoch. |

## Growth and compatibility

A second machine can browse a private URL without sharing filesystem state. Preserve stable IDs, versioned wire types and portable export if a future version moves reviews. A shared database, credential federation and team roles require a separate authority design. Support import of existing HTML as an artifact. Never migrate Lavish sessions in place. Reuse implementation fragments only after a license and dependency inventory. Start with independent adapters and fixture comparisons.
