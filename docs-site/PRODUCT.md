# Proofsheet Documentation Site — Content Model & Product Truth

## What Proofsheet is

Proofsheet is a private, host-local browser review tool for one reviewer and local coding agents. Agents publish structured packets, diagrams, diffs, and interactive HTML prototypes to one stable URL; the reviewer annotates exact passages or modal controls and submits decisions into a durable SQLite inbox that survives browser reloads, agent exits, and day-later returns.

## Approved Design & Scope Decisions

- **Audience & first-viewport showcase (A1):** Balanced showcase with equal focus for **human reviewers**, **designers & PMs** (as the single reviewer), and **coding-agent users/integrators**. The home page immediately demonstrates reviewing a live modal, answering blocking questions, and separating agent output from the saved reviewer batch.
- **Approved Visual Direction (Second Ink · Editorial Red-Pencil layout + Proofsheet D7 Palette):**
  - Layout, typography (`Newsreader 500` display serif + `Libre Franklin` body + `IBM Plex Mono` mono), crisp `1px` hairlines, `1.5px` dashed reviewer marks, soft overlapping elevation, subtle `11px` registration marks, and the interactive **"Separate the inks"** proofsheet hero from **Second Ink (`risograph-web-system`, `seed:4cc85c5c139e16f9`)** refined by Claude Opus 5.6 (`high`).
  - Color palette locked to Proofsheet's main D7 product palette (`DESIGN.md`): quiet architectural paper (`#F4F6F9` / `#FFFFFF`), deep navy overnight band (`#171E3A`), **Agent ink in D7 Rust (`#9A3A0C`)**, **Your ink (Reviewer marks, Annotate & Send) in D7 Cobalt Indigo (`#2B40CF`)**, and **Saved receipts in D7 Green (`#1B6A45`)** — with matching WCAG 2.2 AA dark mode tokens.
- **Diagrams & product captures (A3):** Three repository-backed **static SVGs exported from `archify`** (light and dark variants: `review-loop`, `trust-boundary`, `receipt-recovery`) plus sanitized **3× desktop surgical D7 crops and 2× Retina phone capture** rendered at 1:1 legibility with zero machine paths or private identifiers.
- **Design team (A4):** **Claude Opus 5.6 (`high`)** for visual directions and theme refinement + **Gemini 4 Neon (`high`)** for UX/IA architecture; **GPT-6.3 Astra (`medium`)** for independent code/content verification.

## Verified Product Facts (Enforced Across Docs & README)

1. Exact five-command CLI loop: `open` → `resume --claim` → `ack` → `revise --base N` (when the packet changes) → `reply --input`.
2. Zero-install agent-skill onboarding: `npx skills add <owner>/proofsheet` + `/proofsheet` (Claude Code) or `$proofsheet` (Codex CLI and IDE extension) invoking `npx -y proofsheet-cli` automatically (staged for public npm publication in M7; Node/`pnpm` source-checkout steps live in `/guides/building-from-source/`).
3. Idle budget wording: *"No per-review watchers, workers, or parked network traffic"* (one shared Node + SQLite host runs).
4. Remote access wording: *"Loopback by default; set up a private Tailscale Serve route to review from your phone."*
5. Single reviewer throughout; closing a review or clicking inside a preview never grants approval; durability starts at `Send`.

## Owning Sources & Page Map

| Route | Mode | Reader goal |
| --- | --- | --- |
| `/` (`index.mdx`) | Persuade | Interactive Second Ink showcase + surgical 1:1 real D7 embeds + direct paths for reviewers, designers/PMs, and agent integrators |
| `/guides/quickstart/` | Read | Install the `/proofsheet` agent skill, invoke `/proofsheet` in chat, review in browser, resume in chat, or run `npx -y proofsheet-cli` directly |
| `/guides/reviewing/` | Read | Walk through reviewing an agent's work: Questions vs. Your notes, Annotate above modals, clean revisions, explicit approvals, and Outbox receipts |
| `/guides/authoring-packets/` | Read | Author valid V1 `proofsheet.json` packets, typed blocks, questions, explicit approvals, clean revisions, and layout diagnostics |
| `/guides/previews-and-annotations/` | Read | Sandboxed preview isolation (`trust-boundary.svg`), parent-layer modal annotation, attachments, and revision fallback pins |
| `/guides/whiteboards-and-diagnostics/` | Read | Mermaid-to-Excalidraw whiteboards, local `.excalidrawlib` icon libraries, explicit conflict handling, and viewport layout diagnostics |
| `/guides/remote-access-and-security/` | Read | Loopback-first host, private Tailscale HTTPS setup, 5-minute single-use sign-in links, and trust boundaries |
| `/guides/recovery-and-operations/` | Read | Dropped sends and idempotent retries (`receipt-recovery.svg`), `backup` & `restore --rotate-identity`, `export`, `remove`, and fail-closed `pickup`/`share` |
| `/guides/agent-integration/` | Read | Full agent loop (`review-loop.svg`), `/proofsheet` skill (`skills/proofsheet/SKILL.md`), bounded `poll`, copy-to-resume, scoped `setup`, and Lavish migration |
| `/guides/building-from-source/` | Read | Build from a source checkout with Node 26.15 and `pnpm`, run the bundled field-guide sample, and exercise the manual CLI loop and test suites |
| `/generated/cli-reference/` | Read (generated) | CLI command overview, syntax, environment variables, and exit codes |
| `/generated/playbooks/` | Read (generated) | Built-in D7 design guide and all 8 authoring playbooks |
| `/generated/http-api/` | Read (generated) | Host HTTP API endpoints, auth requirements, and OpenAPI schemas |
| `/generated/version/` | Read (generated) | Build version, Node.js engine, and pnpm runtime contract |

## Visibility & Release Intake (M6 vs M7)

- **M6 (private repository):** `repositoryVisibility: "private"`, `indexing: "unlisted"`, `<meta name="robots" content="noindex,nofollow">` on every HTML page including `404.html`, zero sitemaps, strict `privateText` + machine-path + credential gate (`scripts/check.mjs`).
- **M7 (held for separate owner approval):** `release-setup`, global CLI installation, `agent-toolkit`/Elsie cutover, and public GitHub flip (`public` / `listed` + GitHub Pages).
