#!/usr/bin/env bash
# Puts the documents of earlier runs in the task directory, from the branch of the issue. Run it in the workspace repo.
#   env: ISSUE, GITHUB_REPOSITORY, GITHUB_TOKEN (contents: read)
set -euo pipefail
[[ "${ISSUE:-}" =~ ^[1-9][0-9]*$ ]] || { echo "::error::That is not an issue number."; exit 1; }
folder=".agents/artifacts/issue-$ISSUE"
url="${CLONE_BASE:-https://github.com}/$GITHUB_REPOSITORY.git"
basic=$(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\n')
echo "::add-mask::$basic"
# The token is for these commands only. It is not saved.
remote() { GIT_TERMINAL_PROMPT=0 git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $basic" "$@"; }

rm -rf "$folder"
mkdir -p "$folder"
found=$(remote ls-remote --heads "$url" "refs/heads/issue-$ISSUE") || { echo "::error::Could not read the branches."; exit 1; }
[ -n "$found" ] || { echo "No earlier documents."; exit 0; }
remote fetch --quiet --depth 1 "$url" "refs/heads/issue-$ISSUE"
if git cat-file -e "FETCH_HEAD:$folder" 2>/dev/null; then
  git archive FETCH_HEAD "$folder" | tar -x
fi
ls "$folder"
