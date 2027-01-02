# Example workspace repo

Copy this folder into a private repo in your organisation. Your team owns that repo. It says **what** to work on. The factory, this repository, holds **how**: the workflow, the scripts and the skills.

```mermaid
flowchart LR
  I["Issue comment<br/>@bot /research --ws shop"] --> B[Broker]
  B -->|starts| C["Your workspace repo<br/>factory.yml"]
  C -->|calls at one commit| F["Factory<br/>research.lock.yml"]
  F -->|proves which workflow it is| B
  B -->|short-lived read token| F
  F -->|clones, read only| R[Repos in workspace.json]
  F -->|one answer| I
```

## Your files

| Path | Contents | Needed |
|---|---|---|
| `.github/workflows/factory.yml` | Calls the factory at a fixed commit. | Yes |
| `workspaces/<id>/workspace.json` | The repos that belong together. Nothing discovers them. An optional `project` holds the number of your board. | Yes |
| `workspaces/<id>/AGENTS.md` | The guide: what each repo is and how they connect. | No, but the answers are better with it |
| `skills-lock.json` | Your team's own skills. Make it with `npx skills@1.13.1 add <source> --agent universal`. | No |

To add a workspace, add a folder under `workspaces/`. You do not change a workflow.

## What the agent gets

The run makes this folder on a temporary runner:

```text
AGENTS.md              your guide, then the factory's rules for a remote run
repos/<repo>/          the repos in workspace.json
.agents/skills/        the factory's skills and yours
.agents/artifacts/     the documents the agent writes
.claude/skills/        links to every skill, also the skills inside your repos
```

The names of the factory's skills (today `rpi`) are reserved. The run stops if you use one.

Every workspace uses the flow in [`flows/default.yml`](../../flows/default.yml). Today the workflow runs its `research` phase: questions, then research. It saves the documents and comments on the issue. Your own `workspaces/<id>/flow.yml` is not supported yet.

## Where the results go

The issue says what you need, and people talk there. The documents are on a branch for that issue, and `main` stays clean.

```text
issue 7                                 branch issue-7
  you:  @<bot> /research --ws shop      .agents/artifacts/issue-7/
  bot:  summary, open questions   ──▶     01-request-….md
        links to one exact commit         02-research-questions-….md
  you:  @<bot> /research --ws shop        03-research-….md
        Q1: <your answer>
```

A new run updates the same files in a new commit. An older comment still opens its own version. Do not change the files on the branch by hand during a run.

## Set up

You need a GitHub organisation, a GitHub App, the [broker](../../infra/azure/README.md), and Anthropic [workload identity federation](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation) for your workspace repo.

1. Copy this folder into a new private repo. The name must end with `-workspace`.
2. Replace `workspaces/shop` with your own workspace. Use repos with the same owner as the workspace repo.
3. In `factory.yml`, replace `FACTORY_COMMIT` with a full commit of this repository.
4. Add these repository variables (`gh variable set <name>`). They are identifiers, not secrets.

   | Variable | Value |
   |---|---|
   | `FACTORY_BOT` | The bot name of your GitHub App, such as `my-app[bot]` |
   | `ANTHROPIC_FEDERATION_RULE_ID` | `fdrl_...` |
   | `ANTHROPIC_ORGANIZATION_ID` | Your Anthropic organisation |
   | `ANTHROPIC_SERVICE_ACCOUNT_ID` | `svac_...` |
   | `ANTHROPIC_WORKSPACE_ID` | `wrkspc_...` |

5. Install the GitHub App on the workspace repo and on each listed repo.
6. Add the factory workflow at the same commit to [`config/allowed-workflows.json`](../../config/allowed-workflows.json), with a pull request. The broker reads this file from the repository in its `ALLOWED_WORKFLOWS_FILE` setting. In your own organisation, that is your copy of this repository:

   ```text
   TheCloudPlumbingCo/software-factory-pieces/.github/workflows/research.lock.yml@<commit>
   ```

7. Comment on an issue in the workspace repo: `@<bot> /research --ws <id>`.

To move to a newer factory version, add the new commit to `config/allowed-workflows.json` first. Then change the commit in `factory.yml`. The broker needs no deployment.

## Limits

- **The list gives access.** The broker checks that the requester can write to the workspace repo. It does not check their access to each listed repo.
- **The caller gives `contents: write`.** Only the job that saves the documents uses it. The agent never gets it.
- **Readers see the findings.** Give access to this repo only to people who can read all the listed repos.
- **Skills are instructions.** A person who can merge to a listed repo can add a skill there, and the agent can follow it. List only repos you trust.
- **Research only.** The documents are not saved. The agent posts one comment, and it can be wrong.
