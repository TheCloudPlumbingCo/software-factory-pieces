# azure/

**Role:** the broker. One Container App receives GitHub webhooks, starts a workflow run in the workspace repo, and gives that run short-lived GitHub tokens.

## How it fits together

```mermaid
flowchart LR
    GH["GitHub comment"] -->|webhook| A["Broker<br/>Container App"]
    A --> C[("Cosmos DB<br/>one record per run")]
    A -->|repository_dispatch| W["Workflow run"]
    W -->|"token, complete or fail, with an OIDC token"| A
    A -->|"reaction, failure comment"| GH
```

1. A comment starts with `@bot /research --ws <workspace>`. GitHub sends it to `POST /integrations/github/webhook`.
2. The broker checks the signature and that the author has write access.
3. It saves one record for the run, reacts with "eyes", sends the `repository_dispatch`, and moves the board card.
4. The run asks for its tokens. It proves itself with a GitHub OIDC token on every call.
5. The run posts its own findings. It then reports `complete`, and the broker deletes the record. On `fail`, the broker also posts the message on the issue.

The work of steps 2 and 3 happens inside the webhook request. There is no queue and no timer.

| Route | Use |
| --- | --- |
| `POST /integrations/github/webhook` | The GitHub webhook. Only new issue and pull request comments count. |
| `POST /research-session/{id}/token/{read,publish}` | A short-lived GitHub token for the run |
| `POST /research-session/{id}/{complete,fail}` | The end of the run |
| `GET /healthz` | Health check for the platform |

| File | Contents |
| --- | --- |
| `main.ts` | Settings and wiring |
| `server.ts`, `HttpAdapter.ts` | HTTP |
| `Webhook.ts` | From a comment to a dispatch |
| `OidcProxy.ts` | The run's calls |
| `WorkflowTokens.ts` | The narrow tokens, from `workspace.json` |
| `PendingResearch.ts` | The run records in Cosmos DB |
| `GithubApp.ts`, `GithubProjects.ts` | GitHub API calls |

## Configuration

The Container App gets these settings from Terraform:

- `COSMOS_ENDPOINT`, `COSMOS_DATABASE`, `COSMOS_CONTAINER`
- `BROKER_PUBLIC_ORIGIN`: the app's public address. The runner calls it back. It is also the OIDC audience.
- `ALLOWED_WORKFLOWS_FILE`: the GitHub file with the workflows that may ask for tokens and report, as `owner/repository/path@ref`. Default: [`config/allowed-workflows.json`](../../config/allowed-workflows.json) on `main` of this repository. See "Allowed workflows".
- `AZURE_CLIENT_ID`: the app's managed identity. The app signs in to Cosmos with it. No key is stored.
- `PORT` (8080).
- The GitHub settings, as Key Vault references: `GITHUB_WEBHOOK_SECRET`, `GITHUB_BOT_MENTION_NAME`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`. Terraform also passes `GITHUB_BOT_USER_ID`. The broker does not read it now.

`GITHUB_BOT_MENTION_NAME` must equal the name people write after `@`. With another name, the broker ignores every comment.

Terraform does not create the secrets. Create them in the Key Vault with the names `GITHUB-WEBHOOK-SECRET`, `GITHUB-BOT-MENTION-NAME`, `GITHUB-BOT-USER-ID`, `GITHUB-APP-ID`, `GITHUB-PRIVATE-KEY` (dashes, not underscores).

### Allowed workflows

The broker gives a token only to a workflow in `config/allowed-workflows.json`. Each entry must equal the `job_workflow_ref` that GitHub signs for the run: `owner/repo/.github/workflows/file.yml@ref`. For a caller that uses a commit, the ref is the full commit. For a caller that uses `@main`, it is `refs/heads/main`.

- **To change the list, merge a pull request.** The broker reads the file on each request. It needs no deployment.
- **No file, no token.** If the broker cannot read the file, or one entry is not valid, it refuses every run.
- **Protect the branch.** A person who can merge to it can allow a workflow.
- **Same owner.** The broker reads the file with the GitHub App's access to the workspace repo's owner. Install the App on the repository with the file.

### The board card

The broker moves the card on the workspace's project board. The workflow does not. After GitHub accepts a dispatch for a workspace, the broker looks up the next column in `packages/core/src/CardStates.ts` (today: `research` and `HandedOff` give `Research`). It reads the project number from `workspaces/<id>/workspace.json` in the workspace repo.

A problem with the move is logged and never fails the run.

The GitHub App must hold these permissions for the move: **Contents: read**, **Issues: read**, and the organisation permission **Projects: write**. The broker asks for a token with only the ones each call needs. If the App lacks one, GitHub refuses the token and the log says `could not move the card` or `could not read workspace.json`.

The app uses a user-assigned identity. Its roles must exist before the app reads the secrets. A system-assigned identity exists only after the app, so it would deadlock.

## Deploying

From the repo root:

- `npm run deploy:broker:plan` builds the image, pushes it, and runs `terraform plan`. Nothing changes in Azure.
- `npm run deploy:broker` does the same, asks "Apply this plan?", then applies and prints the outputs.
- Add `-- --yes` to skip the question.

The script needs `docker`, `terraform`, and a logged-in `az`. It also needs `docker login ghcr.io`. The image must be public, because the Container App pulls it with no credentials. The script checks this and tells you what to do.

**First time only.** The Container App reads the secrets when it is created, so the secrets must exist before the full apply.

1. `az login`, and `az account set --subscription <id>`.
2. Create only the vault: `cd terraform && terraform init && terraform apply -target=azurerm_resource_group.main -target=random_string.suffix -target=azurerm_key_vault.main -target=azurerm_role_assignment.deployer_manages_secrets`.
3. Create the five secrets: `az keyvault secret set --vault-name <key_vault_name> --name GITHUB-WEBHOOK-SECRET --value <value>`, and so on.
4. Run `npm run deploy:broker:plan`, read the plan, then run `npm run deploy:broker`.
5. Note the outputs: `webhook_url`, `broker_public_origin`, `key_vault_name`, `container_app_name`.
6. In the GitHub App's settings, set the webhook URL to `webhook_url` and the secret to the value of `GITHUB-WEBHOOK-SECRET`. An App has one webhook URL, so one deployment receives its events at a time.
7. Comment `@<bot> /research --ws <workspace>` on an issue in a workspace repo. Expect an "eyes" reaction, then a workflow run.

Variables: `location` (default `southeastasia`), `stage` (default `dev`), `image`, `max_replicas` (default 2), `budget_alert_emails` (no budget is created while empty), `monthly_budget_usd`, `broker_public_origin`.

## Known limits

- **No automatic retry.** If the broker stops or GitHub fails during a request, no run starts. Comment again, or send the delivery again from the GitHub App's settings (Advanced, Recent Deliveries).
- **A run that never starts is silent.** A run that fails reports it. If GitHub never starts the run, nobody tells the user.
- **One hour for a run.** The record lives for 1 hour (`PENDING_TTL_SECONDS`). A longer run cannot report.
- **Cold start.** The app scales to zero. The first request after idle waits while the app starts. GitHub can mark that delivery as timed out, but the broker still finishes the request.
- **Access check on one repo.** The broker checks the author's access to the workspace repo, not to each repo in `workspace.json`.
