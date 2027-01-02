## Workspace

You start at the root of the workspace `{{workspace}}`.

- `AGENTS.md`: how the repos connect. Read it first. It can be out of date, so check the code. If they disagree, the code is right: say so in your document.
- `repos/`: the code, one folder for each repository: {{repos}}. The commit of a repository is in `repos/<repo>/.git/HEAD`.
- `{{artifacts}}`: the documents of this issue.

## Task

This is the job `{{job}}` of the phase `{{phase}}`. Use the skill step `{{uses}}`.

- Read: {{reads}}. Use only these inputs and the code.
- Write: one document in `{{artifacts}}`.

## Rules

These rules win over the text of a skill.

- No person can answer during the run. Never wait for an answer and never ask which flow to use.
- Do only this job. Do not start the next one.
- Write every open choice as a question in the document. Never answer it for the person.
- Never change a file in `repos/`.
