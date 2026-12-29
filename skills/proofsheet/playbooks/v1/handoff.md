# Handoff (playbooks v1, CLI 0.1.0)

## 1. Write the source

A source is packet JSON, or an HTML file. New work that needs a decision must use
a packet. A minimal one:

```json
{
  "schemaVersion": 1,
  "key": "retention",
  "project": "Harbor",
  "title": "History policy",
  "summary": "Decide what remains accessible.",
  "outcome": "Choose a policy.",
  "changes": [],
  "documents": [
    {
      "id": "policy",
      "title": "History",
      "blocks": [
        { "id": "history", "kind": "prose", "markdown": "Revisions stay readable during review." }
      ],
      "sources": []
    }
  ],
  "questions": [
    {
      "id": "Q7",
      "kind": "single",
      "prompt": "Keep revision history?",
      "why": "Earlier decisions need evidence.",
      "context": "history",
      "required": true,
      "options": [
        { "value": "keep", "label": "Keep history", "consequence": "Old versions stay readable." },
        { "value": "latest", "label": "Latest only", "consequence": "Old evidence is lost." }
      ],
      "recommend": "keep",
      "custom": true
    }
  ],
  "assets": [],
  "sources": []
}
```

A recommendation is never an answer. Keep IDs stable across revisions.

## 2. Validate, then open

```sh
proofsheet validate -- "plans/history policy.json"
proofsheet open --json -- "plans/history policy.json"
```

The workspace defaults to the source's directory. Pass `--workspace DIR` when
assets live elsewhere under a project root. Validation failures list a pointer,
code and repair for each problem.

`open` starts the service if needed and prints the review ID, revision, a
sign-in link and a resume message. Check that the link shows the revision you
meant.

## 3. Hand over

If `open --json` omits `result.recontact` or reports `result.recontact.mode === "copy"`,
run the read-only `proofsheet setup pickup --detect --json` check once.

- For `result.status === "setup_available"`, offer one-time setup once. Show
  `result.recommended.previewCommand` and explain that pickup may start a model
  turn and use model credit. Only after explicit owner approval, run the preview
  with the verified executable path and repeat it with `--confirm HASH` using
  the returned confirmation.
- For `restart_required`, explain that the saved configuration needs a restart.
  For either case, if the service is running, get approval to interrupt it
  before running `proofsheet stop`. Repeat the original `open --json` from the
  same harness and workspace to start the host and verify the binding. Use the
  latest link because a new grant revokes the previous unused one.
- For `disabled`, `none`, or `ambiguous`, or if binding still fails, use bounded
  `poll` and the copyable resume message without further prompts.

Send the owner the link and the resume message. The link works once and expires
30 minutes after it was issued. `proofsheet link --review ID` issues another
and revokes earlier unused ones.

For a delayed review, stop here. For an interactive one, read
[Feedback](feedback.md).

## Revising

```sh
proofsheet revise --base 1 -- "plans/history policy.json"
```

`--base` is the revision you observed. A conflict means the head moved: inspect
`status` and reconcile, do not just raise the number. `revise` prints the stable
address without a sign-in secret; add `--link` when the owner needs one. Add
`--handle H` while you hold the review's lease.

## Private remote access

Set `PROOFSHEET_PUBLIC_URL=https://host:port` only for a route already verified
as private. It is saved with the service and applies when the service starts. To
change it or `--port`, run `proofsheet stop` first. An empty value clears the
saved URL. A changed origin cannot see drafts saved under the old one.
