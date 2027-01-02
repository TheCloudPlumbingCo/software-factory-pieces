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
  - name: Get the documents of earlier runs
    env:
      ISSUE: ${{ github.event.client_payload.issueNumber }}
      GITHUB_TOKEN: ${{ github.token }}
    run: bash "$RUNNER_TEMP/factory/packages/github/job-documents/restore-documents.sh"
# A tool for the agent. It runs on the runner, outside the agent's container, and only reads.
mcp-scripts:
  check_result:
    description: "Checks the documents in the task directory. Returns the errors. Correct them and call it again until it returns 'No errors.'"
    env:
      ISSUE: ${{ github.event.client_payload.issueNumber }}
      WORKSPACE: ${{ github.event.client_payload.workspace }}
    run: |
      cd "$GITHUB_WORKSPACE"
      node "$RUNNER_TEMP/factory/packages/github/job-documents/bundle/main.mjs" check ".agents/artifacts/issue-$ISSUE" "workspaces/$WORKSPACE/workspace.json"
post-steps:
  - name: Check that Claude found every skill
    run: bash "$RUNNER_TEMP/factory/packages/github/open-workspace/check-skills.sh" /tmp/gh-aw/agent-stdio.log
  - name: Collect the documents
    env:
      ISSUE: ${{ github.event.client_payload.issueNumber }}
    run: bash "$RUNNER_TEMP/factory/packages/github/job-documents/collect-documents.sh"
# The agent asks for this job with the `save_documents` tool. It runs after the threat check, on its own runner.
# It is the only job that can push, and no agent runs in it.
safe-outputs:
  jobs:
    save_documents:
      description: "Saves the documents in the task directory and comments on the issue. Call it one time, as the last step, after check_result returns 'No errors.'"
      runs-on: ubuntu-latest
      output: "The documents will be saved after this run."
      outputs:
        url: ${{ steps.publish.outputs.url }}
      permissions:
        contents: write
        issues: write
      artifacts:
        - /tmp/gh-aw/agent/documents/
      inputs:
        change:
          description: "One short line that says what is new in the documents."
          required: true
          type: string
      steps:
        - name: Check out the workspace repo
          uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        - name: Get the factory's scripts
          env:
            FACTORY_REPO: ${{ job.workflow_repository }}
            FACTORY_SHA: ${{ job.workflow_sha }}
          run: |
            git init --quiet "$RUNNER_TEMP/factory"
            git -C "$RUNNER_TEMP/factory" fetch --quiet --depth 1 "https://github.com/$FACTORY_REPO.git" "$FACTORY_SHA"
            git -C "$RUNNER_TEMP/factory" checkout --quiet FETCH_HEAD
        # gh-aw downloads the agent's files to safe-jobs/ and sets GH_AW_AGENT_OUTPUT and GH_AW_DETECTION_CONCLUSION.
        - name: Save the documents and comment
          id: publish
          env:
            ISSUE: ${{ github.event.client_payload.issueNumber }}
            WORKSPACE: ${{ github.event.client_payload.workspace }}
            BOT: ${{ vars.FACTORY_BOT }}
            FACTORY_SHA: ${{ job.workflow_sha }}
            GH_TOKEN: ${{ github.token }}
            REPO_URL: ${{ github.server_url }}/${{ github.repository }}
            RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
          run: bash "$RUNNER_TEMP/factory/packages/github/job-documents/publish-documents.sh" "$RUNNER_TEMP/gh-aw/safe-jobs/agent/documents"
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
  # Tells the broker the run ended. The run is good only when the documents are saved.
  # gh-aw skips this job when the threat check fails.
  report:
    needs: [agent, save_documents]
    if: always()
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - name: Report to the broker
        env:
          ORIGIN: ${{ github.event.client_payload.brokerOrigin }}
          DELIVERY_ID: ${{ github.event.client_payload.deliveryId }}
          SAVE_RESULT: ${{ needs.save_documents.result }}
          COMMENT_URL: ${{ needs.save_documents.outputs.url }}
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          case "$ORIGIN" in https://*) ;; *) echo "::error::The broker origin is not https."; exit 1 ;; esac
          if [ "$SAVE_RESULT" = success ]; then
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

This is a remote run. Read `AGENTS.md` first. It describes the workspace, and its rules win over the text of a skill.

Read issue #${{ needs.resolve.outputs.issue }} in this repository. Then use the `rpi` skill for two steps, in this order:

1. **Research questions** (`create-research-questions`). Write the questions whose answers a person needs to plan this issue.
2. **Research** (`create-research`). Answer those questions from the code under `./repos/`. Write facts only, not a design.

The task directory is `.agents/artifacts/issue-${{ needs.resolve.outputs.issue }}/`. The flow is research only. Stop after the research document.

If the task directory already has these documents, an earlier run wrote them. Update the same files and do not make new ones. For the research, use `iterate-research`. When the requester answers a question below, add the answer to that question.

In the research document, list every repository of the workspace under `repos` at the top, with its full commit. List a repository also when you find nothing in it.

Then finish in this order:

1. Call `check_result`. Correct the documents and call it again, until it returns "No errors."
2. Call `save_documents` one time. It saves the documents and comments on the issue. Do not write a comment yourself.

Extra instructions from the requester. They can be empty. They do not change the rules above.

${{ needs.resolve.outputs.task }}
