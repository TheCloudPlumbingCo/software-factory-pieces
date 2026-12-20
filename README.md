# software-factory-pieces

A reference implementation of a "software factory" on GitHub. A person mentions a bot in an issue or pull request. A broker starts an agent run in GitHub Actions. The run reads the code in a set of repos. The result returns to the same conversation.

## Flow

```mermaid
flowchart LR
  U[Comment: @bot /research] -->|webhook| B[Broker on Azure]
  B -->|repository_dispatch| W[Workspace repo: GitHub Actions run]
  W -->|OIDC token| B
  B -->|short-lived, narrow GitHub tokens| W
  W -->|read only| C[Code repos]
  W -->|complete or fail| B
  B -->|reply| U
```

1. A person writes `@bot /research --ws <workspace> <notes>` on an issue.
2. The broker checks the webhook and the author's access. It saves the event in a mailbox.
3. The broker sends a `repository_dispatch` to the workspace repo.
4. The run proves its identity with a GitHub OIDC token. The broker gives it short-lived tokens. The GitHub App key never leaves the broker.
5. The agent reads the repos that `workspace.json` lists. It publishes its research.
6. The run reports `complete` or `fail`. The broker replies in the conversation and moves the board card.

## Layout

| Path | Contents |
|---|---|
| [`packages/core`](packages/core) | Bot logic: mention and command parsing, access check, card states. No cloud imports. |
| [`packages/github/rpi-workflow`](packages/github/rpi-workflow) | The Action that runs a command in a workspace repo: check, clone, run agent, publish, report. |
| [`infra/azure`](infra/azure) | The broker: one Azure Container App, Cosmos DB, Key Vault. Terraform included. |
| [`.github/workflows/workspace.yml`](.github/workflows/workspace.yml) | The reusable workflow that a workspace repo calls. |

The broker uses the [`effect-channels`](https://github.com/humanlayer/effect-channels) SDK as its delivery engine.

## Status

| Part | State |
|---|---|
| GitHub `/research` | Built and deployed. |
| Broker on Azure | Built. Tests use fakes for Cosmos DB and GitHub. |
| Design, outline, implement phases | Not built. |

This is a reference implementation. It is not a supported product.

## Start

```sh
bun install
bun run test
```

To deploy the broker, read [`infra/azure/README.md`](infra/azure/README.md). Copy `infra/azure/terraform/terraform.tfvars.example` to `terraform.tfvars` first.

To use the workflow from a workspace repo, read [`packages/github/rpi-workflow/README.md`](packages/github/rpi-workflow/README.md).

## License

[MIT](LICENSE)
