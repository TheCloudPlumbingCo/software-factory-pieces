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
  B -->|reaction, failure message| U
  W -->|summary, links| U
```

1. A person writes `@bot /research --ws <workspace> <notes>` on an issue.
2. The broker checks the webhook and the author's access. It saves a record of the run.
3. The broker sends a `repository_dispatch` to the workspace repo.
4. The run proves its identity with a GitHub OIDC token. The broker gives it short-lived tokens. The GitHub App key never leaves the broker.
5. The agent reads the repos that `workspace.json` lists. It writes documents, and a tool checks them.
6. A separate job, without an agent, saves the documents on the branch `issue-<number>`. It comments on the issue with the summary, the open questions and links.
7. The run reports `complete` or `fail`. On `fail`, the broker says so in the conversation.

## Layout

| Path | Contents |
|---|---|
| [`packages/core`](packages/core) | Bot logic: command parsing and card states. No cloud imports. |
| [`.github/workflows/research.md`](.github/workflows/research.md) | The shared workflow that a client's workspace repo calls. Claude runs in it with [gh-aw](https://github.com/github/gh-aw). |
| [`packages/github/open-workspace`](packages/github/open-workspace) | Its scripts: clone the listed repos, install the skills, write the guide. |
| [`packages/github/job-documents`](packages/github/job-documents) | Checks the documents, writes their metadata, and saves them on the branch of the issue. |
| [`packages/github/job-prompt`](packages/github/job-prompt) | One prompt template for every job of a flow. The workflow does not use it yet. |
| [`flows/default.yml`](flows/default.yml) | The phases, jobs and approvals of every workspace. |
| [`examples/workspace`](examples/workspace) | A client's workspace repo, to copy into your organisation. It lists the repos that belong together. |
| [`config/allowed-workflows.json`](config/allowed-workflows.json) | The workflows that the broker gives tokens to. |
| [`infra/azure`](infra/azure) | The broker: one Azure Container App, Cosmos DB, Key Vault. Terraform included. |
| [`packages/github/rpi-workflow`](packages/github/rpi-workflow), [`workspace.yml`](.github/workflows/workspace.yml) | The older Copilot Action and its reusable workflow. |

## Status

| Part | State |
|---|---|
| GitHub `/research` | Built and deployed. The shared workflow has had real runs. Saving the documents on a branch is new and has no real run yet. |
| Broker on Azure | Built. Tests use fakes for Cosmos DB and GitHub. |
| Design, outline, implement phases | Not built. |

This is a reference implementation. It is not a supported product.

## Start

```sh
bun install
bun run test
```

To deploy the broker, read [`infra/azure/README.md`](infra/azure/README.md). Copy `infra/azure/terraform/terraform.tfvars.example` to `terraform.tfvars` first.

To create a workspace repo, read [`examples/workspace/README.md`](examples/workspace/README.md).

To use the older Copilot workflow from a workspace repo, read [`packages/github/rpi-workflow/README.md`](packages/github/rpi-workflow/README.md).

## License

[MIT](LICENSE)
