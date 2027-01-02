# Job documents

An agent writes Markdown for people. Programs need fields. This package reads the fields from a few fixed sections, and refuses a document that does not have them.

```mermaid
flowchart LR
  A[Agent writes the document] --> C{check_result}
  C -->|errors| A
  C -->|no errors| S[Save job]
  S -->|metadata at the top| B[(branch issue-N)]
  S -->|summary, questions, links| I[Issue comment]
```

## The fixed parts

| Part | Rule |
|---|---|
| `repos` at the top | Every repository of the workspace, with its full commit |
| `## Summary` | Starts with one short paragraph that gives the answer |
| `## Open Questions` | `### Q1. <question>` with `- Why:`, and optionally `- Options:`, `- Recommendation:` and `- Answer:`. Or only "None." |

The rest of the document is free. The templates are in the `rpi` skill that [`skills-lock.json`](../open-workspace/skills-lock.json) names.

The save job adds this at the top. A question is open while its `answer` is `null`.

```yaml
summary: The retry delay is set in two repositories.
questions:
  - id: Q1
    question: Which profile does production use?
    why: It is not in the repositories.
    answer: null
```

The check shows that a document has the right form. It cannot show that the text is true, so a person must still read it.

## Scripts

| Script | Where it runs | What it does |
|---|---|---|
| `restore-documents.sh` | Before the agent | Gets the documents of earlier runs |
| `bundle/main.mjs check` | The agent calls it | Lists the errors |
| `collect-documents.sh` | After the agent | Copies the documents for the next jobs and for gh-aw's threat check |
| `publish-documents.sh` | The save job | Checks again, writes the metadata, saves, comments |
| `save-documents.sh` | The save job | Commits to `issue-<number>`. Tries again when another job saved first |

`bundle/main.mjs` is `src/` in one file, so a run needs no install. Make it with `bun run build`.
