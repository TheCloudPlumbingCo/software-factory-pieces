#!/usr/bin/env bash
# Fails when Claude Code did not find a skill in .claude/skills. Its first log line lists the skills it found.
#   usage: check-skills.sh <agent log>
set -euo pipefail
shopt -s nullglob
found=$(grep -ahoE '\{.*"subtype":"init".*\}' "$1" | head -n 1 | jq -r '.skills[]') \
  || { echo "::error::The agent log has no list of skills."; exit 1; }
missing=0
for file in .claude/skills/*/SKILL.md; do
  name=$(basename "$(dirname "$file")")
  grep -qxF -- "$name" <<<"$found" || { echo "::error::Claude did not find the skill '$name'."; missing=1; }
done
[ "$missing" = 0 ] && echo "Claude found every skill."
exit "$missing"
