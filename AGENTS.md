# Agent instructions

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Bot logic: command parsing and card states. No cloud imports. |
| `.github/workflows/research.md` | The shared workflow that client workspace repos call. Run `gh aw compile research` after a change; never edit the `.lock.yml`. |
| `packages/github/open-workspace` | Scripts of the shared workflow: make the folder the agent works in, and check its skills. |
| `packages/github/job-documents` | Scripts and TypeScript of the shared workflow: check the agent's documents, save them, comment. Run `bun run build` there after a change, and commit `bundle/main.mjs`. |
| `packages/github/job-prompt` | `job.md`, the one prompt template for every flow job, and the TypeScript that fills it in. The workflow does not use it yet. |
| `flows/default.yml` | The phases, jobs and approvals of every workspace. |
| `packages/github/rpi-workflow` | The older Copilot Action that runs a command in a workspace repo. |
| `examples/workspace` | A client's workspace repo, to copy. It holds settings only. Scripts belong in `packages/github`. |
| `config/allowed-workflows.json` | The workflows that the broker gives tokens to. A merge to `main` is live at once. |
| `infra/azure` | The broker on Azure Container Apps, with its Terraform. |
| `.github/workflows/workspace.yml` | The older Copilot reusable workflow. |

## Commands

- Install: `bun install`
- Test all packages: `bun run test`
- Typecheck: `bun run typecheck`

## Rules

- `packages/core` must not import a cloud SDK. A test checks this.
- Do not commit `.env` files, `*.tfvars`, Terraform state, or plans. `.gitignore` covers them.
- Write repository documentation in Markdown. Use Mermaid for diagrams.
- Put personal agent rules in `AGENTS.local.md`. Git ignores that file.
