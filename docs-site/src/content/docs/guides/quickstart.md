---
title: Quickstart
description: Add the /proofsheet agent skill, open your first browser review from chat, mark up a plan or modal, and resume in the same conversation.
---

Proofsheet is designed to work like any other agent skill — no repository clone, no `pnpm` setup, and no global install. Add the skill once, then use `/proofsheet` in Claude Code or `$proofsheet` in the Codex CLI or IDE extension.

## 1. Install the agent skill

Add the Proofsheet skill once across Claude Code, Codex, Antigravity, Cursor, OpenCode, and other compatible agents:

```sh
npx skills add kelvicthrust/proofsheet
```

You do not need to install the CLI globally. The skill uses `proofsheet` on `PATH` or runs its pinned CLI release via `npx`. It consults `--help`, `design`, and `playbook` for flags and packet formats.

## 2. Ask for a review in chat

Try this in Claude Code. In Codex, replace the first word with `$proofsheet`.

```text
/proofsheet Draft the North Ridge rollout plan with a release dialog preview
```

Your agent validates the packet (or standalone HTML file), starts the local host service on `127.0.0.1` if needed, and gives you a private single-use link with a `#grant=...` fragment.

:::caution[30-minute sign-in links, 12-hour live sessions]
Each sign-in link (`#grant=...`) works once and expires 30 minutes after issuance. Opening it exchanges the grant for a **12-hour browser sign-in**, so you have plenty of time to read and annotate. Never log or paste the sign-in URL into shared transcripts. The same browser can reopen the review during that time from the old link or the plain address, even if you closed every tab. After 12 hours, or on another device, ask your agent for a fresh link (`link --review ID`). Submitted receipts and revisions stay on the host across devices, while unsent drafts stay in the browser where you wrote them.
:::

## 3. Review in your browser

Open the printed URL in Chromium, Safari, or Firefox:

1. **Answer questions in the right rail:** Review each question's context and rationale, select an option, add an optional note, and click **Queue answer**. Agent recommendations are never preselected.
2. **Annotate text, images, or pop-ups:** Click **Annotate** and select any sentence, image, table cell, or HTML element — including buttons inside open native `<dialog>` modals — without triggering controls. Queue your comment.
3. **Send from the Outbox:** Review your queued items, add an optional batch-level message, and click **Send**. The host commits the batch to local SQLite and returns a durable receipt.

## 4. Resume in the same chat

Reply in your agent chat right away or the next morning:

```text
I sent my Proofsheet feedback — pick it up and update the plan.
```

Your agent runs `resume --claim`, acknowledges each item, applies the authorized changes, publishes Revision 2 on the same review page, and answers each note individually.

:::tip[Optional automatic pickup for Orca, Paseo, and custom clients]
Want clicking **Send** in the Outbox to automatically wake your chat when no listener is active? Proofsheet supports opt-in host-local pickup for **Orca Chat**, **Orca terminals**, **Paseo**, **terminal mailboxes**, and **custom executable bridges** (for desktop apps or IDEs). Run `npx -y proofsheet-cli setup pickup --detect --json` — or let the `/proofsheet` skill offer one-time setup automatically. See [Agent Integration](../agent-integration/#harness-aware-automatic-pickup-setup) for details.
:::

## Opening a file directly (optional)

You can also open any standalone HTML file or V1 `proofsheet.json` packet directly from your terminal without installing globally:

```sh
npx -y proofsheet-cli open -- review.html
```

To stop the shared local service cleanly without deleting any stored reviews or receipts:

```sh
npx -y proofsheet-cli stop
```

## Updating Proofsheet

Proofsheet never self-updates or phones home in the background. Because the `/proofsheet` skill pins its matching `proofsheet-cli` version and commands such as `open` and `resume` automatically restart an idle older host, one command keeps everything up to date:

```sh
npx skills update proofsheet
```

- **If you installed `proofsheet-cli` globally:** upgrade with `npm install -g proofsheet-cli@latest` (or remove the global copy with `npm uninstall -g proofsheet-cli` to use the skill-pinned `npx` flow).
- **Checking versions or restarting manually:** if another review holds an active listener when you upgrade, Proofsheet skips auto-restart so it never interrupts that turn. Check `cliVersion` vs `serviceVersion` and restart manually once idle:

```sh
npx -y proofsheet-cli@latest update --check
npx -y proofsheet-cli@latest stop
```

All existing SQLite reviews, submitted receipts, and browser drafts stay intact across host restarts.

## Next steps

- Walk through the full reviewer experience in [Review an Agent's Work](../reviewing/).
- Learn how to design multi-document packets in [Authoring Packets](../authoring-packets/).
- Explore scoped hooks and Lavish coexistence in [Agent Integration](../agent-integration/).
- Contributors working from a local checkout: see [Building from Source](../building-from-source/).
