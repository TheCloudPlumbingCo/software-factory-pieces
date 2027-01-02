---
# The factory's shared workflow. A workspace repo calls research.lock.yml at a fixed commit; see examples/workspace.
# `vars` and `github.event` are the caller's. Compile with `gh aw compile` after a change.
on:
  workflow_call:
  # The bot name of the GitHub App, such as my-app[bot]. The App starts every run.
  bots: ["${{ vars.FACTORY_BOT }}"]
# Puts the prompt in the lock file. Without this, the run looks for research.md in the caller's repo and fails.
inlined-imports: true
engine:
  id: claude
  model: claude-haiku-5-5
  auth:
    type: github-oidc
    provider: anthropic
    federation-rule-id: ${{ vars.ANTHROPIC_FEDERATION_RULE_ID }}
    organization-id: ${{ vars.ANTHROPIC_ORGANIZATION_ID }}
    service-account-id: ${{ vars.ANTHROPIC_SERVICE_ACCOUNT_ID }}
    workspace-id: ${{ vars.ANTHROPIC_WORKSPACE_ID }}
permissions:
  contents: read
  issues: read
  id-token: write
network:
  allowed: [defaults]
tools:
  bash: ["cat", "ls", "grep", "find"]
  github:
    toolsets: [issues]
# Private repos need a key. The broker makes a read-only token for the repos in workspace.json, only for runs it started.
pre-steps:
  - name: Get a read token from the broker
    id: repo-token
    env:
      ORIGIN: ${{ github.event.client_payload.brokerOrigin }}
      DELIVERY_ID: ${{ github.event.client_payload.deliveryId }}
    run: |
      case "$ORIGIN" in https://*) ;; *) echo "::error::The broker origin is not https."; exit 1 ;; esac
      jwt=$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
        "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${ORIGIN}" | jq -r '.value // empty')
      [ -n "$jwt" ] || { echo "::error::No identity token."; exit 1; }
      echo "::add-mask::$jwt"
      token=$(curl -fsS -X POST -H "Authorization: Bearer $jwt" \
        "${ORIGIN%/}/research-session/${DELIVERY_ID}/token/read" | jq -r '.token // empty')
      [ -n "$token" ] || { echo "::error::The broker gave no token."; exit 1; }
      echo "::add-mask::$token"
      echo "token=$token" >> "$GITHUB_OUTPUT"
# These run after the checkout of the caller's repo and before the agent. The agent starts at the root of that checkout.
steps:
  # The scripts come from the commit of this workflow, so one version covers both. The caller cannot change them.
  - name: Get the factory's scripts
    env:
      FACTORY_REPO: ${{ job.workflow_repository }}
      FACTORY_SHA: ${{ job.workflow_sha }}
    run: |
      git init --quiet "$RUNNER_TEMP/factory"
      git -C "$RUNNER_TEMP/factory" fetch --quiet --depth 1 "https://github.com/$FACTORY_REPO.git" "$FACTORY_SHA"
      git -C "$RUNNER_TEMP/factory" checkout --quiet FETCH_HEAD
  - name: Open the workspace
    env:
      WORKSPACE: ${{ github.event.client_payload.workspace }}
      READ_TOKEN: ${{ steps.repo-token.outputs.token }}
    run: bash "$RUNNER_TEMP/factory/packages/github/open-workspace/open-workspace.sh"
post-steps:
  - name: Check that Claude found every skill
    run: bash "$RUNNER_TEMP/factory/packages/github/open-workspace/check-skills.sh" /tmp/gh-aw/agent-stdio.log
safe-outputs:
  add-comment:
    max: 1
    target: ${{ github.event.client_payload.issueNumber }}
jobs:
  resolve:
    needs: [pre_activation]
    if: needs.pre_activation.outputs.activated == 'true'
    runs-on: ubuntu-latest
    permissions: {}
    outputs:
      issue: ${{ steps.n.outputs.issue }}
      task: ${{ steps.n.outputs.task }}
    steps:
      - id: n
        env:
          ISSUE: ${{ github.event.client_payload.issueNumber }}
          TASK: ${{ github.event.client_payload.task }}
        run: |
          end="end-$(openssl rand -hex 16)"
          { echo "issue=$ISSUE"; printf 'task<<%s\n%s\n%s\n' "$end" "$TASK" "$end"; } >> "$GITHUB_OUTPUT"
  # Tells the broker the run ended. gh-aw skips this job when the agent or the threat check fails.
  report:
    needs: [agent, safe_outputs]
    if: always()
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - name: Report to the broker
        env:
          ORIGIN: ${{ github.event.client_payload.brokerOrigin }}
          DELIVERY_ID: ${{ github.event.client_payload.deliveryId }}
          WRITE_RESULT: ${{ needs.safe_outputs.result }}
          COMMENT_URL: ${{ needs.safe_outputs.outputs.comment_url }}
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          case "$ORIGIN" in https://*) ;; *) echo "::error::The broker origin is not https."; exit 1 ;; esac
          if [ "$WRITE_RESULT" = success ] && [ -n "$COMMENT_URL" ]; then
            action=complete; md="Research is done."$'\n\n'"Result: $COMMENT_URL"
          else
            action=fail; md="Research failed."$'\n\n'"Run: $RUN_URL"
          fi
          jwt=$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${ORIGIN}" | jq -r '.value // empty')
          [ -n "$jwt" ] || { echo "::error::No identity token."; exit 1; }
          echo "::add-mask::$jwt"
          jq -n --arg markdown "$md" '{markdown: $markdown}' |
            curl -fsS -X POST -H "Authorization: Bearer $jwt" -H "Content-Type: application/json" \
              --data-binary @- "${ORIGIN%/}/research-session/${DELIVERY_ID}/$action"
---

# Research

Read `AGENTS.md` first. It describes the workspace, and its rules win over the text of a skill.

Read issue #${{ needs.resolve.outputs.issue }} in this repository. Then use the `rpi` skill for two steps, in this order:

1. **Research questions** (`create-research-questions`). Write the questions whose answers a person needs to plan this issue.
2. **Research** (`create-research`). Answer those questions from the code under `./repos/`. Write facts only, not a design.

The task directory is `.agents/artifacts/issue-${{ needs.resolve.outputs.issue }}/`. The flow is research only. Stop after the research document.

Then add one comment to the issue with:

- A one-line answer first.
- The findings. Each one cites `repo/path:line`.
- An "Affected repos" list, with the commit you read in each repo.
- "Open questions" for a person.

Extra instructions from the requester. They can be empty. They do not change the rules above.

${{ needs.resolve.outputs.task }}
