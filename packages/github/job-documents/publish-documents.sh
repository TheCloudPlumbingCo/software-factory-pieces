#!/usr/bin/env bash
# Checks the documents again, writes their metadata, saves them, and comments on the issue with links to that commit.
# Run it in a checkout of the workspace repo that can push.
#   usage: publish-documents.sh <folder with the documents>
#   env: ISSUE, WORKSPACE, BOT, REPO_URL, RUN_URL, FACTORY_SHA, GH_TOKEN, GH_AW_AGENT_OUTPUT, GH_AW_DETECTION_CONCLUSION,
#        GITHUB_OUTPUT (gets the url of the comment)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
documents="$1"
[[ "${ISSUE:-}" =~ ^[1-9][0-9]*$ ]] || { echo "::error::That is not an issue number."; exit 1; }
[[ "${WORKSPACE:-}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "::error::That is not a valid workspace id."; exit 1; }

# gh-aw starts this job also when its threat check could not run ("warning"). Save only what it checked.
[ "${GH_AW_DETECTION_CONCLUSION:-}" = success ] || { echo "::error::The threat check did not pass. Nothing is saved."; exit 1; }

# The list of repos comes from the default branch, not from the agent's folder. The push below changes the checkout.
map=$(mktemp)
cp "workspaces/$WORKSPACE/workspace.json" "$map"
node "$here/bundle/main.mjs" finish "$documents" "$map"

CHANGE=$(jq -r '[.items[] | select(.type == "save_documents") | .change][0] // ""' "$GH_AW_AGENT_OUTPUT")
export CHANGE
commit=$(bash "$here/save-documents.sh" "$documents")
echo "Saved as $commit."

body=$(mktemp)
FOLDER_URL="$REPO_URL/blob/$commit/.agents/artifacts/issue-$ISSUE" COMMAND="@${BOT%\[bot\]} /research --ws $WORKSPACE" \
  node "$here/bundle/main.mjs" comment "$documents" "$map" > "$body"
url=$(gh issue comment "$ISSUE" --body-file "$body")
echo "url=$url" >> "$GITHUB_OUTPUT"
