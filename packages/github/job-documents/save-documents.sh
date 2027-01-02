#!/usr/bin/env bash
# Commits documents to the branch of the issue. Run it in a checkout of the workspace repo that can push.
# The branch starts from the checked out commit. Files of earlier jobs stay. Prints the commit.
#   usage: save-documents.sh <folder with the documents>
#   env: ISSUE, RUN_URL, FACTORY_SHA, and optionally CHANGE (one line from the agent)
set -euo pipefail
source=$(cd "$1" && pwd)
[[ "${ISSUE:-}" =~ ^[1-9][0-9]*$ ]] || { echo "::error::That is not an issue number." >&2; exit 1; }
branch="issue-$ISSUE"
folder=".agents/artifacts/issue-$ISSUE"
start=$(git rev-parse HEAD)
change=$(printf '%s' "${CHANGE:-}" | tr -s '[:space:][:cntrl:]' ' ' | cut -c1-200)
message="research: issue #$ISSUE"$'\n\n'"${change:+$change$'\n\n'}Run: $RUN_URL"$'\n'"Factory: $FACTORY_SHA"

for attempt in 1 2 3 4 5; do
  found=$(git ls-remote --heads origin "refs/heads/$branch")
  if [ -n "$found" ]; then
    git fetch --quiet --depth 1 origin "refs/heads/$branch"
    git checkout --quiet --force --detach FETCH_HEAD
  else
    git checkout --quiet --force --detach "$start"
  fi
  mkdir -p "$folder"
  cp "$source"/*.md "$folder/"
  git add --force -- "$folder"
  if ! git diff --cached --quiet; then
    git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit --quiet -m "$message"
  fi
  # A refused push means that another job saved first. Look again and add to its commit.
  if git push --quiet origin "HEAD:refs/heads/$branch" 2>/dev/null; then
    git rev-parse HEAD
    exit 0
  fi
  sleep "${RETRY_SECONDS:-$attempt}"
done
echo "::error::Could not push to $branch. Check that the caller gives 'contents: write'." >&2
exit 1
