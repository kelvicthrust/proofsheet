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
proofsheet open -- "plans/history policy.json"
```

The workspace defaults to the source's directory. Pass `--workspace DIR` when
assets live elsewhere under a project root. Validation failures list a pointer,
code and repair for each problem.

`open` starts the service if needed and prints the review ID, revision, a
sign-in link and a resume message. Check that the link shows the revision you
meant.

## 3. Hand over

Send the owner the link and the resume message. The link works once and expires
five minutes after it was issued. `proofsheet link --review ID` issues another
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
