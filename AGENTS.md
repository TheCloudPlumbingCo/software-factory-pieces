# Agent instructions

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Bot logic: mention and command parsing, access check, card states. No cloud imports. |
| `packages/github/rpi-workflow` | The GitHub Action that runs a command in a workspace repo. |
| `infra/azure` | The broker on Azure Container Apps, with its Terraform. |
| `.github/workflows/workspace.yml` | The reusable workflow that workspace repos call. |

## Commands

- Install: `bun install`
- Test all packages: `bun run test`
- Typecheck: `bun run typecheck`

## Rules

- `packages/core` must not import a cloud SDK. A test checks this.
- Do not commit `.env` files, `*.tfvars`, Terraform state, or plans. `.gitignore` covers them.
- Write repository documentation in Markdown. Use Mermaid for diagrams.
- Put personal agent rules in `AGENTS.local.md`. Git ignores that file.
