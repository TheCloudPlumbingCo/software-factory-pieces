#!/usr/bin/env bash
# Copies the documents out of the agent's folder, for the jobs after it. Run it at the root of the workspace.
#   /tmp/gh-aw/agent/documents/    the save job gets this folder. gh-aw does not upload hidden folders such as .agents/
#   /tmp/gh-aw/aw-documents.patch  the same text. The threat check of gh-aw reads each aw-*.patch file
#   env: ISSUE, and optionally OUT (tests)
set -euo pipefail
shopt -s nullglob
[[ "${ISSUE:-}" =~ ^[1-9][0-9]*$ ]] || { echo "::error::That is not an issue number."; exit 1; }
folder=".agents/artifacts/issue-$ISSUE"
out="${OUT:-/tmp/gh-aw}"
rm -rf "$out/agent/documents" "$out"/aw-documents.patch
mkdir -p "$out/agent/documents"
# The agent can write links. Follow none, so that no other file of the runner gets out.
[ "$(realpath "$folder")" = "$(pwd -P)/$folder" ] || { echo "::error::The task directory is a link."; exit 1; }
for file in "$folder"/*.md; do
  if [ -f "$file" ] && [ ! -L "$file" ]; then cp "$file" "$out/agent/documents/"; fi
done
cd "$out/agent/documents"
for file in *.md; do
  # `git diff` exits 1 when there is a difference, and a new file is always different.
  git diff --no-index -- /dev/null "$file" >> "$out/aw-documents.patch" || [ $? = 1 ]
done
ls -l
